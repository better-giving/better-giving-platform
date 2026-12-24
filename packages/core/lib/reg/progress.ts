import { reg_ineligibility } from "../stripe-connect/card-data";
import { entity_types, type IReg, valid_payout_holder } from "./schema";

export class Progress {
  r: IReg;
  routing_on: boolean;

  /** @param routing_on - the `STRIPE_CONNECT_ROUTING` switch, which only the
   * server reads, so a client caller takes it from its loader; `step` and
   * `steps` honour it */
  constructor(reg: IReg, routing_on: boolean) {
    this.r = reg;
    this.routing_on = routing_on;
  }

  get init() {
    const { id, r_id } = this.r;
    return { id, r_id: r_id };
  }

  /** step 1 */
  get contact() {
    const {
      r_first_name: fn,
      r_last_name: ln,
      o_name: on,
      r_org_role: or,
      rm,
    } = this.r;

    if (fn && ln && on && or && rm) {
      return {
        ...this.init,
        r_first_name: fn,
        r_last_name: ln,
        o_name: on,
        r_org_role: or,
        r_org_role_other: this.r.r_org_role_other,
        r_contact_number: this.r.r_contact_number,
        rm: rm,
        rm_referral_code: this.r.rm_referral_code,
        rm_other: this.r.rm_other,
      };
    }
    return undefined;
  }

  /** step 2 */
  get org() {
    const $ = this.contact;
    const { o_website: w, o_hq_country: c, o_designation: d } = this.r;
    if (w && c && d && $) {
      return {
        o_website: w,
        o_hq_country: c,
        o_activity_countries: this.r.o_active_in_countries,
        o_designation: d,
        // carried for approval, never required: the step is done without it
        o_slug: this.r.o_slug,
        ...$,
      };
    }
    return undefined;
  }

  /** identity seeded on screen 1 — clears with `org`; not a step anyone visits */
  get org_type() {
    const $ = this.org;
    const { o_type: ot } = this.r;
    return $ && ot ? { o_type: ot, ...$ } : undefined;
  }

  /** the u.s. fiscal sponsorship paths' own step: documents for path a, the
   * project for path b. undefined for any other type, which has no such step */
  get fs_details() {
    const $ = this.org_type;
    if (!$) return undefined;
    const r = this.r;
    if ($.o_type === "us-npo-no-irs-letter") {
      const ok =
        r.o_incorporation_state &&
        r.o_articles_of_incorporation &&
        r.o_good_standing_cert &&
        r.o_ein_letter;
      return ok ? $ : undefined;
    }
    if ($.o_type === "us-model-c") {
      const people = r.o_responsible_individuals ?? [];
      const ok =
        people.length > 0 &&
        people.every((p) => p.id_doc) &&
        (r.o_budget_doc || r.o_budget_amount != null) &&
        valid_payout_holder(r);
      return ok ? $ : undefined;
    }
    return undefined;
  }

  /** step 3: what staff review of a fiscal sponsorship applicant, before any
   * agreement is sent */
  get fs_docs() {
    const $ = this.org_type;
    if (!$) return undefined;
    const { o_type, ...rest3 } = $;
    const r = this.r;
    if (o_type === "other") {
      const {
        r_proof_of_identity: poi,
        o_proof_of_reg: por,
        o_registration_number: rn,
      } = r;
      return poi && por && rn
        ? {
            r_proof_of_identity: poi,
            o_proof_of_reg: por,
            o_registration_number: rn,
            o_type,
            ...rest3,
          }
        : undefined;
    }
    if (o_type === "us-npo-no-irs-letter" || o_type === "us-model-c") {
      if (!this.fs_details) return undefined;
      return {
        // path a and b upload other documents (`fs_details`)
        r_proof_of_identity: undefined,
        o_proof_of_reg: undefined,
        o_registration_number:
          (o_type === "us-npo-no-irs-letter"
            ? r.o_ein
            : r.o_registration_number) ?? undefined,
        o_type,
        ...rest3,
      };
    }
    return undefined;
  }

  /** the agreement's attachment a. path b's budget and people come from its
   * project step, so its agreement does not need them typed */
  get attachment_a() {
    const r = this.r;
    const typed =
      r.o_type === "us-model-c" ||
      (r.o_project_budget_summary && r.o_project_individuals);
    return r.o_project_name &&
      r.o_project_purpose &&
      r.o_project_activities &&
      r.o_project_locations &&
      r.o_results_publication &&
      typed
      ? {
          o_project_name: r.o_project_name,
          o_project_purpose: r.o_project_purpose,
          o_project_activities: r.o_project_activities,
          o_project_locations: r.o_project_locations,
          o_results_publication: r.o_results_publication,
        }
      : undefined;
  }

  /** the agreement's answers on top of `fs_docs`: asked once staff send the
   * agreement, so an application is submitted without them */
  get docs_fsa() {
    const $ = this.fs_docs;
    if (!$) return undefined;
    const r = this.r;
    const entity = r.o_legal_entity_type;
    if (!entity) return undefined;
    const grantee = r.o_legal_name && r.o_jurisdiction && this.attachment_a;

    if ($.o_type === "other") {
      // a single project description satisfies the 2024 agreement.
      if (!r.o_project_description && !grantee) return undefined;
    } else if (!grantee || !entity_types(r).includes(entity)) {
      return undefined;
    }
    return { ...$, o_legal_entity_type: entity };
  }

  /** the agreement's signing link */
  get fsa_url() {
    const $ = this.docs_fsa;
    const { o_fsa_signing_url: u } = this.r;
    return u && $ ? { o_fsa_signing_url: u, ...$ } : undefined;
  }

  /** the signed agreement: what approving a fiscal sponsorship takes */
  get fsa_signed() {
    const $ = this.fsa_url;
    const { o_fsa_signed_doc_url: x } = this.r;
    return $ && x ? { o_fsa_signed_doc_url: x, ...$ } : undefined;
  }

  /** 501(c)(3) counterpart of `fs_docs` — seeded on screen 1, crosses org
   * details into banking; not a step anyone visits */
  get docs_ein() {
    const $ = this.org_type;
    if (!$) return undefined;
    const { o_type, ...rest3 } = $;
    if (o_type !== "501c3") return undefined;

    const { o_ein: n } = this.r;
    return n ? { o_ein: n, o_type, ...rest3 } : undefined;
  }

  /** whether stripe can ever pay this org, fiscal sponsorship and hq country
   * judged; undefined until the identity step is done */
  get stripe_eligible() {
    const $3 = this.fs_docs || this.docs_ein;
    return $3 && reg_ineligibility($3) === null;
  }

  /** step 4: a saved bank, or a stripe account connected in any status from
   * an org stripe can serve, whatever the `STRIPE_CONNECT_ROUTING` switch */
  get banking() {
    const $3 = this.fs_docs || this.docs_ein;
    if (!$3) return undefined;
    const { o_bank_id: bid, o_bank_statement: bos } = this.r;
    const acct = this.r.o_stripe_account_id ?? null;
    const bank =
      bid && bos
        ? { o_bank_id: bid, o_bank_statement: bos }
        : { o_bank_id: null, o_bank_statement: null };
    if (!bank.o_bank_id && !(acct && this.stripe_eligible)) return undefined;
    return { ...bank, o_stripe_account_id: acct, ...$3 };
  }

  /** `banking`, less a stripe-only answer while routing is off
   * @param routing_on - the `STRIPE_CONNECT_ROUTING` switch */
  banking_with(routing_on: boolean) {
    const b = this.banking;
    return b && (b.o_bank_id || routing_on) ? b : undefined;
  }

  /** 1 contact · 2 org · 3 documents · 4 banking · 5 review & submit —
   * a fiscal sponsorship type sits at 3 until its documents are in (path a and
   * b on their own page, `fs_details`). the agreement is no step: it is signed
   * after review. the seeded ein satisfies `docs_ein`,
   * so a 501(c)(3) crosses 2 → 4; a stored one with no ein, or a row with no
   * `o_type`, stays at 3 */
  get step() {
    if (this.banking_with(this.routing_on)) return 5;
    if (this.docs_ein || this.fs_docs) return 4;
    if (this.org) return 3;
    if (this.contact) return 2;
    return 1;
  }
  /** the four collecting steps, review excluded — index 2 (documents) is
   * already true for a 501(c)(3) */
  get steps(): boolean[] {
    return [
      this.contact,
      this.org,
      this.docs_ein || this.fs_docs,
      this.banking_with(this.routing_on),
    ].map((x) => !!x);
  }
}
