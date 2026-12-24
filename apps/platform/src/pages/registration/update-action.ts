import { type ActionFunction, data, redirect, replace } from "react-router";
import { safeParse } from "valibot";
import { check_email_url, request_login_link, to_auth } from "#/.server/auth";
import { reg_user } from "#/pages/registration/data/reg-user";
import {
  current_version,
  wizard_exit,
} from "#/pages/registration/data/step-loader";
import type { IStepFieldErrors } from "#/pages/registration/types";
import { resp } from "@/helpers/https";
import { msg } from "@/queue";
import type { IReg } from "@/reg";
import { Progress } from "@/reg/progress";
import { GRANT_UPDATE_TYPE, steps } from "@/reg/routes";
import {
  EDITABLE,
  fs_details_type,
  type IFsaDocs,
  type IResponsibleIndividual,
  type IUpdateFsDetails,
  reg_id,
  reg_update as reg_update_schema,
  same_w9_payee,
  valid_payout_holder,
} from "@/reg/schema";
import {
  FOREIGN_DOC,
  may_store_doc,
  REG_DOC_FIELDS,
  reg_id_docs,
} from "$/doc-access";
import { stripe as stripe_env } from "$/env";
import { enqueue } from "$/kit/queue";
import { db } from "$/pg/db";
import { npo_slug_taken } from "$/pg/queries/npo";
import {
  reg_get,
  reg_update_from,
  type TRegAttrs,
} from "$/pg/queries/registration";

const details_path: Record<
  keyof Omit<IUpdateFsDetails, "update_type">,
  "us-npo-no-irs-letter" | "us-model-c"
> = {
  o_incorporation_state: "us-npo-no-irs-letter",
  o_articles_of_incorporation: "us-npo-no-irs-letter",
  o_good_standing_cert: "us-npo-no-irs-letter",
  o_ein_letter: "us-npo-no-irs-letter",
  o_responsible_individuals: "us-model-c",
  o_budget_doc: "us-model-c",
  o_budget_amount: "us-model-c",
  o_budget_costs: "us-model-c",
  o_payout_holder_type: "us-model-c",
  o_payout_holder_name: "us-model-c",
};

const changed = (prev: string | undefined, next: string | undefined) =>
  next !== undefined && prev !== next;

const same_people = (
  a: IResponsibleIndividual[] = [],
  b: IResponsibleIndividual[] = []
) =>
  a.length === b.length &&
  a.every(
    (p, i) =>
      p.name === b[i].name &&
      p.email === b[i].email &&
      p.role === b[i].role &&
      p.id_doc === b[i].id_doc
  );

export interface IUpdateActionOpts {
  /** the contact step: reachable by a draft-grant holder, whose address is not
   * proven yet. finishing it is what asks for the proof. */
  registrant?: boolean;
  /** redirect to `next` even when the application is already complete, where
   * a save otherwise goes straight to the summary. banking: its saved state is
   * where the stripe card shows. the redirect replaces the history entry, so
   * a `next` that is the posting step itself leaves no duplicate behind Back. */
  next_always?: boolean;
}

/** `next` is a function where the step it hands off to depends on the
 * application itself — org details branches on `o_type` (see `after_org`). */
export const update_action =
  (
    next: string | ((reg: IReg) => string),
    opts?: IUpdateActionOpts
  ): ActionFunction =>
  async ({ request, params, url }) => {
    const ru = await reg_user(request, !!opts?.registrant);
    if (!ru) return to_auth(url);
    const { user, grant } = ru;

    const p1 = safeParse(reg_id, params.reg_id);
    if (p1.issues) return resp.fail(400, p1.issues[0].message);
    const rid = p1.output;
    const p2 = safeParse(reg_update_schema, await request.json());
    if (p2.issues) return resp.fail(400, p2.issues[0].message);
    const upd8 = p2.output;

    // the grant opens the contact step and nothing else — the later steps'
    // fields are not its to write, whichever url the post lands on.
    if (grant && upd8.update_type !== GRANT_UPDATE_TYPE) throw resp.status(403);

    const reg = await reg_get(rid);
    if (!reg) throw resp.status(404, `reg:${rid} not found`);

    if (reg.r_id !== user.email && user.role !== "admin") {
      throw resp.status(401);
    }

    const { update_type, ...fields } = upd8;
    if (
      update_type === "org" &&
      upd8.o_hq_country !== undefined &&
      upd8.o_hq_country !== reg.o_hq_country
    ) {
      return resp.fail(
        400,
        "Change your country on the organization type step."
      );
    }
    if (update_type === "fs-details") {
      const keys = Object.keys(fields) as (keyof typeof details_path)[];
      if (
        !keys.length ||
        keys.some((key) => details_path[key] !== reg.o_type)
      ) {
        return resp.fail(
          400,
          "These details don't match the application type."
        );
      }
    }
    if (update_type === "fs-details" && reg.o_type === "us-model-c") {
      const project = { ...reg, ...upd8 };
      if (
        project.o_budget_doc &&
        (project.o_budget_amount != null || project.o_budget_costs)
      ) {
        return resp.fail(
          400,
          "Choose either a budget upload or a spending summary."
        );
      }
      if (
        (project.o_payout_holder_name != null ||
          project.o_payout_holder_type != null) &&
        !valid_payout_holder(project)
      ) {
        return resp.fail(
          400,
          "Choose the legal name on your agreement or a listed person as the account holder."
        );
      }
    }
    const attrs: TRegAttrs = { ...fields, status: "01" as const };
    const stored_ids = reg_id_docs(reg.o_responsible_individuals);
    const foreign =
      REG_DOC_FIELDS.some((k) => {
        const next = attrs[k];
        return next != null && !may_store_doc(user.id, next, reg[k]);
      }) ||
      // a person's id may move between rows as people are added and removed
      reg_id_docs(attrs.o_responsible_individuals).some(
        (next) =>
          !stored_ids.includes(next) && !may_store_doc(user.id, next, undefined)
      );
    if (foreign) return resp.fail(400, FOREIGN_DOC);

    //resets
    const prog = new Progress(reg, stripe_env.connect_routing);
    const state_changed =
      update_type === "fs-details" &&
      upd8.o_incorporation_state !== undefined &&
      upd8.o_incorporation_state !== reg.o_incorporation_state;
    if (state_changed) attrs.o_jurisdiction = upd8.o_incorporation_state;

    const details_changed =
      update_type === "fs-details" &&
      (Object.keys(fields) as (keyof typeof details_path)[]).some((key) =>
        key === "o_responsible_individuals"
          ? !same_people(reg[key] ?? [], upd8[key])
          : (upd8[key] ?? null) !== (reg[key] ?? null)
      );

    const reviewed = fs_details_type(reg.o_type);
    const contact_changed =
      update_type === GRANT_UPDATE_TYPE &&
      (changed(reg.r_first_name, upd8.r_first_name) ||
        changed(reg.r_last_name, upd8.r_last_name) ||
        changed(reg.o_name, upd8.o_name) ||
        changed(reg.r_org_role, upd8.r_org_role) ||
        (reviewed && changed(reg.r_org_role_other, upd8.r_org_role_other)));

    const docs_changed =
      update_type === "fsa-doc" &&
      (Object.keys(fields) as (keyof IFsaDocs)[]).some(
        (key) => upd8[key] !== reg[key]
      );
    const reset_agreement = reviewed
      ? (reg.fsa_review_requested_at ||
          reg.fsa_released_at ||
          reg.o_fsa_signing_url ||
          reg.o_fsa_doc_eid) &&
        (details_changed || contact_changed || docs_changed)
      : prog.fsa_url && contact_changed;
    if (reset_agreement) {
      attrs.fsa_review_requested_at = null;
      attrs.fsa_released_at = null;
      attrs.o_w9_weld_eid = null;
      attrs.o_fsa_template_eid = null;
      attrs.o_fsa_signing_url = null;
      attrs.o_fsa_signed_doc_url = null;
      // the eid is what `is_fsa_doc_eid` recognises the agreement by, so it is
      // also what keeps the download open to anyone holding the link. leaving
      // it behind revokes the record and not the capability.
      attrs.o_fsa_doc_eid = null;
    }
    if (reg.o_w9_doc_eid && !same_w9_payee(reg, { ...reg, ...fields }))
      attrs.o_w9_doc_eid = null;

    /* identity + its resets are change-identity.ts's, not a step's */

    // applications don't reserve a slug against each other: only a
    // nonprofit's current or former one counts, and approval drops one that
    // is a nonprofit's current slug by then. a non-editable application skips
    // the lookup: the write below exits it
    if (
      upd8.update_type === "org" &&
      upd8.o_slug &&
      reg.status &&
      EDITABLE.includes(reg.status)
    ) {
      if (await npo_slug_taken(upd8.o_slug)) {
        const refusal: IStepFieldErrors = {
          field_errors: { o_slug: `Slug "${upd8.o_slug}" is already taken` },
        };
        return data(refusal, { status: 400 });
      }
    }

    const updated = await reg_update_from(
      db,
      rid,
      EDITABLE,
      attrs,
      current_version(reg)
    );
    if (!updated.won) {
      // a tab left open past submit or approval: where its loader would send it
      const exit = updated.row && wizard_exit(updated.row);
      if (exit) return redirect(exit);
      throw resp.status(
        409,
        "This application can't be edited while it is under review or approved."
      );
    }
    await enqueue(msg("reg-updated", updated.row));

    /* the address is asked to prove itself here rather than at the marketing
     * form: a lead that never finished this step is one we mailed nothing. */
    if (grant) {
      const to = `/register/${rid}/${steps.org_details}`;
      await request_login_link({
        email: user.email,
        redirect_to: to,
        headers: request.headers,
      });
      return redirect(check_email_url({ email: user.email, redirect_to: to }));
    }

    if (reviewed && reset_agreement) return redirect(`../${steps.fsa}`);
    if (prog.step === 5 && !opts?.next_always)
      return redirect(`../${steps.summary}`);
    const to = `../${typeof next === "string" ? next : next(reg)}`;
    return opts?.next_always ? replace(to) : redirect(to);
  };
