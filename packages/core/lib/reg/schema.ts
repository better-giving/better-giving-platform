import { country_names } from "../constants/countries";
import type { PayoutMethod } from "../payouts";
import {
  $,
  $req,
  https_url,
  org_designation,
  org_slug,
  reg_number_format,
  reg_number_lower,
} from "../schemas";
import { person_name } from "../schemas/person-name";

export type { OrgDesignation as EndowDesignation, UnSdgNum } from "../schemas";

import * as v from "valibot";
import { max_date, min_date } from "./constants";

const org_roles = [
  "president",
  "vice-president",
  "secretary",
  "treasurer",
  "ceo",
  "cfo",
  "board-member",
  "leadership-team",
  "fundraising-finance",
  "legal",
  "communications",
  "other",
  "executive-director",
] as const;
export const org_role = v.picklist(org_roles, "required");
export type TRole = v.InferOutput<typeof org_role>;

const referral_methods = [
  "referral",
  "better-giving-alliance",
  "discord",
  "facebook",
  "linkedin",
  "medium",
  "press",
  "search-engines",
  "twitter",
  "other",
] as const;

const url = v.pipe($req, v.url("invalid url"));
export const referral_method = v.picklist(referral_methods, "required");
export type TReferralMethod = v.InferOutput<typeof referral_method>;

export const reg_id = v.pipe($, v.uuid("invalid reference number"));

/**
 * 01 - in-progress
 * 02 - in-review
 * 03 - approved
 * 04 - rejected
 */
const statuses = ["01", "02", "03", "04"] as const;
export const status = v.picklist(statuses);
export type TStatus = v.InferOutput<typeof status>;

/** draft and rejected: the applicant's to edit and resubmit. under review and
 * approved belong to review. */
export const EDITABLE: TStatus[] = ["01", "04"];

/** us ein as collected on the first screen: 9 digits, dashes/spaces tolerated
 * on input and stripped, so what lands in `o_ein` matches what the wizard and
 * `npos.registration_number` hold. */
const ein_9 = v.pipe(
  $req,
  v.transform((x) => x.replace(/[\s-]/g, "")),
  v.regex(/^\d{9}$/, "9 digits, like 12-3456789")
);

/** - `501c3`: a u.s. 501(c)(3) with an irs determination letter
 * - `us-npo-no-irs-letter`: a u.s. nonprofit corporation without one (path a)
 * - `us-model-c`: a u.s. individual, unincorporated group or company running
 *   a charitable project (path b)
 * - `other`: an organization based in another country
 *
 * every type but `501c3` signs the fiscal sponsorship agreement. */
export const org_types = [
  "501c3",
  "us-npo-no-irs-letter",
  "us-model-c",
  "other",
] as const;
const org_type = v.picklist(org_types);
export type TOrgType = v.InferOutput<typeof org_type>;

/** what staff send a fiscal sponsorship applicant to sign: a w-9, the
 * fiscal sponsorship agreement */
export type TSignDoc = "w9" | "fsa";

/** each org type's label for applicants and staff */
export const org_type_labels: Record<TOrgType, string> = {
  "501c3": "U.S. 501(c)(3) nonprofit",
  "us-npo-no-irs-letter": "U.S. nonprofit corporation without 501(c)(3) status",
  "us-model-c":
    "U.S. individual, unincorporated group, or company running a charitable project",
  other: "Organization based outside the U.S.",
};

/** whether the type signs the fiscal sponsorship agreement */
export const is_fs_type = (t: TOrgType | null | undefined) =>
  !!t && t !== "501c3";

/** whether the type answers step 3 on a page of its own: documents for
 * path a, the project for path b */
export const fs_details_type = (t: TOrgType | null | undefined) =>
  t === "us-npo-no-irs-letter" || t === "us-model-c";

/** what says where an application is with its documents, off the row */
interface ISignRow {
  o_type?: TOrgType | null;
  status?: TStatus | null;
  w9_sent_at?: string | null;
  o_w9_doc_eid?: string | null;
  fsa_released_at?: string | null;
  o_fsa_signed_doc_url?: string | null;
}

export interface ISignDoc {
  doc: TSignDoc;
  /** when staff last sent it */
  sent_at?: string | null;
  /** where the signed copy opens, once there is one */
  signed_url?: string | null;
}

/** the documents an application's type signs, each with where it is. staff
 * send them during review, in any order, and approve once all are signed */
export const sign_docs = (reg: ISignRow): ISignDoc[] => {
  if (!is_fs_type(reg.o_type)) return [];
  const fsa: ISignDoc = {
    doc: "fsa",
    sent_at: reg.fsa_released_at,
    signed_url: reg.o_fsa_signed_doc_url,
  };
  if (reg.o_type !== "us-model-c") return [fsa];
  const w9: ISignDoc = {
    doc: "w9",
    sent_at: reg.w9_sent_at,
    signed_url: reg.o_w9_doc_eid && `/api/anvil-doc/${reg.o_w9_doc_eid}`,
  };
  return [w9, fsa];
};

/** whether approval has every signature it takes */
export const all_signed = (reg: ISignRow) =>
  sign_docs(reg).every((d) => d.signed_url);

/** the documents sent and not signed yet, in the order the applicant is shown
 * them */
export const open_docs = (reg: ISignRow): TSignDoc[] =>
  reg.status === "02"
    ? sign_docs(reg)
        .filter((d) => d.sent_at && !d.signed_url)
        .map((d) => d.doc)
    : [];

/** staff's label for a review that is past reading the answers */
export const signing_status = (reg: ISignRow): string | undefined => {
  if (reg.status !== "02") return undefined;
  if (open_docs(reg).length > 0) return "Waiting for signature";
  return all_signed(reg) && sign_docs(reg).some((d) => d.sent_at)
    ? "Ready to approve"
    : undefined;
};

/** whether staff send this nonprofit's payouts by hand: they set it to manual
 * wire, or it is on path b, whose agreement pays grantees in installments that
 * staff approve against the project's budget */
export const paid_by_hand = (
  r: Pick<IReg, "payout_method" | "o_type">
): boolean => is_wired(r) || r.o_type === "us-model-c";

/** staff set it to manual wire: banking asks for a bank statement, and a bank
 * account saved before that isn't used */
export const is_wired = (r: Pick<IReg, "payout_method">): boolean =>
  r.payout_method === "manual_wire";

/** set to manual wire, with the bank details for it confirmed */
export const has_wire = (
  r: Pick<IReg, "payout_method" | "wire_confirmed_at">
): boolean => is_wired(r) && !!r.wire_confirmed_at;

const unincorporated_group = "Unincorporated association";

/** whether path b's choice of account name is complete: the grantee's own
 * name needs no more, a person must be one of the responsible individuals */
export const valid_payout_holder = (
  r: Pick<
    IReg,
    | "o_payout_holder_name"
    | "o_payout_holder_type"
    | "o_responsible_individuals"
  >
) => {
  if (r.o_payout_holder_type === "grantee") return true;
  const name = r.o_payout_holder_name?.trim();
  return (
    !!name &&
    r.o_payout_holder_type === "person" &&
    (r.o_responsible_individuals ?? []).some((p) => p.name.trim() === name)
  );
};

/** the name path b's bank account must be in: the grantee's legal name as the
 * agreement has it, or the responsible individual chosen */
export const payout_holder_name = (
  r: Pick<
    IReg,
    "o_payout_holder_type" | "o_legal_name" | "o_payout_holder_name"
  >
) => {
  const name =
    r.o_payout_holder_type === "grantee"
      ? r.o_legal_name
      : r.o_payout_holder_name;
  return name?.trim() || undefined;
};

export const entity_types = (
  r: Pick<IReg, "o_type" | "o_payout_holder_type">
): string[] => {
  if (r.o_type === "us-npo-no-irs-letter") return ["Nonprofit corporation"];
  if (r.o_type === "us-model-c") {
    // no other group may be paid to a responsible individual's own account
    return r.o_payout_holder_type === "person"
      ? [unincorporated_group]
      : [
          "Individual",
          unincorporated_group,
          "Limited liability company",
          "Corporation",
        ];
  }
  return [];
};

/** whether the type is identified by an ein */
export const ein_type = (t: TOrgType | null | undefined) =>
  t === "501c3" || t === "us-npo-no-irs-letter";

/** what the duplicate check matches a u.s. type on and what
 * `npos.hq_country` stores */
export const US_COUNTRY = "United States";

/** An editable U.S. application marked international needs a deliberate
 * choice before collecting documents. Issued packets keep their own path. */
export const needs_us_choice = (reg: IReg) =>
  !!reg.status &&
  EDITABLE.includes(reg.status) &&
  reg.o_type === "other" &&
  reg.o_hq_country === US_COUNTRY &&
  !reg.o_fsa_doc_eid &&
  !reg.o_fsa_signing_url &&
  !reg.o_fsa_signed_doc_url;

/** a person answerable for a path b project and its money, as stored in
 * `o_responsible_individuals`; `id_doc` is their government id upload */
export const responsible_individual = v.object({
  name: $req,
  role: $req,
  email: v.pipe(
    $req,
    v.toLowerCase(),
    v.email("full address, like name@example.com")
  ),
  id_doc: url,
});
export interface IResponsibleIndividual extends v.InferOutput<
  typeof responsible_individual
> {}

/** `o_type`, the identity column it implies, and the hq country all travel as
 * one unit: `Progress` derives the step from which columns are non-null, and
 * `docs_ein` is `undefined` unless `o_type === "501c3"` while `org` is
 * `undefined` without `o_hq_country`, which the org step doesn't ask a u.s.
 * applicant for. Writing any of the three without the others caps the
 * application at a step it can never pass, so they are never separable here. */
const us_501c3_identity = {
  o_type: v.literal("501c3"),
  o_ein: ein_9,
  o_hq_country: v.literal(US_COUNTRY),
} as const;

const us_npo_identity = {
  o_type: v.literal("us-npo-no-irs-letter"),
  o_ein: ein_9,
  o_hq_country: v.literal(US_COUNTRY),
} as const;

/** path b may have no ein, so its identity holds none */
const us_model_c_identity = {
  o_type: v.literal("us-model-c"),
  o_hq_country: v.literal(US_COUNTRY),
} as const;

const international_country = (country: string) =>
  country !== US_COUNTRY && country_names.includes(country);
const country_message = "Select your country of registration.";

const intl_identity = {
  o_type: v.literal("other"),
  o_hq_country: v.pipe($req, v.check(international_country, country_message)),
  o_registration_number: reg_number_lower("Enter your registration number."),
} as const;

const reg_new_base = {
  r_id: v.pipe($req, v.toLowerCase(), v.email()),
  referrer: v.optional($req),
  /** seeded only when the entry point already collected it — the marketing
   * lead forms ask for it, the wizard's own start screen doesn't. the contact
   * step asks for it either way and prefills from here. */
  o_name: v.optional($req),
} as const;

export const reg_new = v.variant("o_type", [
  v.object({ ...reg_new_base, ...us_501c3_identity }),
  v.object({ ...reg_new_base, ...us_npo_identity }),
  v.object({ ...reg_new_base, ...us_model_c_identity }),
  v.object({ ...reg_new_base, ...intl_identity }),
]);

/** org type + identity as a form: what the first screen collects to create an
 * application, and what the change-identity screen re-collects to correct one.
 * flat rather than a variant so react-hook-form has one field set to register
 * against; the branch that doesn't apply is dropped by `reg_new` on the
 * server. */
export const reg_start_fv = v.pipe(
  v.object({
    o_type: org_type,
    // the branch that isn't showing submits nothing, so every identity field
    // has to survive its own absence — requiredness is the partialChecks' job
    o_ein: v.optional(
      v.pipe(
        $,
        v.transform((x) => x.replace(/[\s-]/g, ""))
      ),
      ""
    ),
    o_hq_country: v.optional($, ""),
    o_registration_number: v.optional($, ""),
  }),
  v.forward(
    v.partialCheck(
      [["o_type"], ["o_ein"]],
      (i) => !ein_type(i.o_type) || /^\d{9}$/.test(i.o_ein),
      "9 digits, like 12-3456789"
    ),
    ["o_ein"]
  ),
  v.forward(
    v.partialCheck(
      [["o_type"], ["o_hq_country"]],
      (i) => i.o_type !== "other" || international_country(i.o_hq_country),
      country_message
    ),
    ["o_hq_country"]
  ),
  v.forward(
    v.partialCheck(
      [["o_type"], ["o_registration_number"]],
      (i) => i.o_type !== "other" || !!i.o_registration_number,
      "Enter your registration number."
    ),
    ["o_registration_number"]
  ),
  v.forward(
    v.partialCheck(
      [["o_type"], ["o_registration_number"]],
      (i) =>
        i.o_type !== "other" ||
        !i.o_registration_number ||
        v.is(reg_number_format, i.o_registration_number),
      ({ input }) =>
        v.safeParse(reg_number_format, input.o_registration_number).issues?.[0]
          ?.message ?? "invalid format"
    ),
    ["o_registration_number"]
  ),
  v.transform((i) => ({
    ...i,
    o_registration_number: i.o_registration_number.toLowerCase(),
  }))
);
export interface IRegStartFv extends v.InferOutput<typeof reg_start_fv> {}

export const reg_resume_fv = v.object({ reference: v.pipe($req, reg_id) });
export interface IRegResumeFv extends v.InferOutput<typeof reg_resume_fv> {}

export interface IRegInternal {
  id: string;
  created_at: string;
  updated_at: string;
  /** @deprecated */
  env?: never;
}

const o_project_description_max_length = 4000;
const long_text = v.pipe(
  $req,
  v.maxLength(
    o_project_description_max_length,
    ({ requirement }) => `can't be more than ${requirement} chars`
  )
);
const short_text = v.pipe(
  $req,
  v.maxLength(
    200,
    ({ requirement }) => `can't be more than ${requirement} chars`
  )
);

/** the agreement's answers as a form. which answers it requires depends on the
 * org type, so every one is optional here and `schema_of` names the
 * required ones; `Progress.docs_fsa` is what the server holds the merged row
 * to. */
export const fsa_docs_fv = v.object({
  o_legal_name: v.optional(short_text),
  o_legal_entity_type: $req,
  /** a u.s. state, asked on the u.s. paths; `other` falls back to
   * `o_hq_country` */
  o_jurisdiction: v.optional(short_text),
  /** required for `other`; optional for path b; path a's is `o_ein` */
  o_registration_number: v.optional(
    v.lazy((x) => (typeof x === "string" && x.trim() ? reg_number_lower() : $))
  ),
  /** project description for the 2024 agreement */
  o_project_description: v.optional(long_text),
  o_project_name: v.optional(short_text),
  o_project_purpose: v.optional(long_text),
  o_project_activities: v.optional(long_text),
  o_project_locations: v.optional(long_text),
  /** typed on the agreement by path a; path b's comes from its project step */
  o_project_budget_summary: v.optional(long_text),
  o_project_individuals: v.optional(long_text),
  o_results_publication: v.optional(long_text),
});

const fsa_docs = v.object({
  ...fsa_docs_fv.entries,
  /** `other` only, asked in the application */
  r_proof_of_identity: v.optional(url),
  o_proof_of_reg: v.optional(url),
});

/** o_budget_amount is a signed 32-bit integer in Postgres. */
export const MAX_BUDGET_USD = 2_147_483_647;

/** the u.s. fiscal sponsorship paths' own step: documents for path a, the
 * project for path b */
export const fs_details_fv = v.object({
  o_incorporation_state: v.optional($req),
  o_articles_of_incorporation: v.optional(url),
  o_good_standing_cert: v.optional(url),
  o_ein_letter: v.optional(url),
  o_responsible_individuals: v.optional(
    v.pipe(
      v.array(responsible_individual),
      v.minLength(1, "Add at least one person."),
      v.maxLength(10, "Add at most 10 people.")
    )
  ),
  o_budget_doc: v.optional(v.nullable(url)),
  /** whole u.s. dollars for the next 12 months */
  o_budget_amount: v.optional(
    v.nullable(
      v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(MAX_BUDGET_USD))
    )
  ),
  o_budget_costs: v.optional(v.nullable(long_text)),
  o_payout_holder_type: v.optional(v.picklist(["grantee", "person"])),
  o_payout_holder_name: v.optional(v.nullable(short_text)),
});

export interface IFsaDocs extends v.InferOutput<typeof fsa_docs> {}
export type IRegNew = v.InferOutput<typeof reg_new>;

export const _update_contact_fv = v.object({
  r_first_name: person_name,
  r_last_name: person_name,
  r_contact_number: v.optional($),
  r_org_role: org_role,
  r_org_role_other: v.optional($req),
  rm: referral_method,
  /** when `referral_method = "referral"` : may be empty */
  rm_referral_code: v.optional($),
  /** when `referral_method = "other"` : may be empty */
  rm_other: v.optional($),
  o_name: $req,
});

const _update_contact = v.object({
  update_type: v.literal("contact"),
  ...v.partial(_update_contact_fv).entries,
});

export interface IUpdateContact extends v.InferOutput<typeof _update_contact> {}

const update_contact = v.pipe(
  _update_contact,
  // referral method - referral
  v.forward(
    v.partialCheck(
      [["rm"], ["rm_referral_code"]],
      (i) => (i.rm === "referral" ? !!i.rm_referral_code : true),
      "required"
    ),
    ["rm_referral_code"]
  ),
  // referral method - other
  v.forward(
    v.partialCheck(
      [["rm"], ["rm_other"]],
      (i) => (i.rm === "other" ? !!i.rm_other : true),
      "required"
    ),
    ["rm_other"]
  ),
  // org role other
  v.forward(
    v.partialCheck(
      [["r_org_role"], ["r_org_role_other"]],
      (i) => (i.r_org_role === "other" ? !!i.r_org_role_other : true),
      "required"
    ),
    ["r_org_role_other"]
  )
);

export const update_org_fv = v.object({
  o_website: https_url({ required: true }),
  o_hq_country: $req,
  o_active_in_countries: v.optional(v.array($)),
  o_designation: org_designation,
  /** optional: an empty slug never holds an application back */
  o_slug: v.optional(org_slug),
});

const update_org = v.object({
  update_type: v.literal("org"),
  ...v.partial(update_org_fv).entries,
  /** cleared is stored as null */
  o_slug: v.optional(
    v.pipe(
      org_slug,
      v.transform((x) => x || null)
    )
  ),
  /** @deprecated */
  o_kyc_donors_only: v.optional(v.boolean()),
  /** @deprecated */
  o_un_sdg: v.optional(v.array(v.number())),
});

export interface IUpdateOrg extends v.InferOutput<typeof update_org> {}

/** org type and the identity column it implies, as they sit on a stored row.
 * Not a member of `reg_update`: `reg_update` is the wizard steps' contract,
 * and these two are written as a unit by `reg_new` at creation and by the
 * change-identity screen afterwards — both on `reg_start_fv`/`ein_9`. */
export interface IRegIdentity {
  o_type?: TOrgType;
  o_ein?: string;
}

/** what only the server writes for the u.s. fiscal sponsorship paths */
export interface IRegUsFsPaths {
  /** weld-data eid of the applicant's current w-9 form; the callback
   * must accept only this one */
  o_w9_weld_eid?: string | null;
  /** document group eid of the signed w-9 */
  o_w9_doc_eid?: string | null;
}

const update_fsa_docs = v.object({
  update_type: v.literal("fsa-doc"),
  ...v.partial(fsa_docs).entries,
});
export interface IUpdateFsaDocs extends v.InferOutput<typeof update_fsa_docs> {}

const update_fs_details = v.object({
  update_type: v.literal("fs-details"),
  ...fs_details_fv.entries,
});
export interface IUpdateFsDetails extends v.InferOutput<
  typeof update_fs_details
> {}

const update_bank_fv = v.object({
  /** wise recipient id */
  o_bank_id: $req,
  o_bank_statement: url,
});

const update_bank = v.object({
  update_type: v.literal("banking"),
  ...v.partial(update_bank_fv).entries,
});

export interface IUpdateBank extends v.InferOutput<typeof update_bank> {}

export const reg_update = v.variant("update_type", [
  update_contact,
  update_org,
  update_fsa_docs,
  update_fs_details,
  update_bank,
]);

export type TRegUpdate = v.InferOutput<typeof reg_update>;

type Attr<T extends { update_type: string }> = Omit<T, "update_type">;

export interface IRegUpdateables
  extends
    Attr<IUpdateContact>,
    Attr<IUpdateOrg>,
    Attr<IUpdateFsaDocs>,
    Attr<IUpdateFsDetails>,
    Attr<IUpdateBank>,
    IRegIdentity {
  status_rejected_reason?: string;
}

export interface IRegUpdateInternal {
  /** when staff last sent the agreement for signing */
  fsa_released_at?: string | null;
  o_fsa_signing_url?: string;
  o_fsa_signed_doc_url?: string;
  o_fsa_doc_eid?: string;
  /** Anvil template the current signing packet was cast from. */
  o_fsa_template_eid?: string | null;
  /** stripe connected account; approval copies it to `npos.stripe_account_id` */
  o_stripe_account_id?: string | null;
  /** set by staff. `wise` doesn't mean paid by wise: read `paid_by_hand`, as
   * approval does for `npos.payout_method` */
  payout_method?: PayoutMethod;
  /** when the applicant last confirmed the bank details of a manual wire */
  wire_confirmed_at?: string | null;
  status: TStatus;
  status_approved_npo_id?: number;
  /** when staff last sent the w-9 for signing */
  w9_sent_at?: string | null;
}

export interface IReg
  extends IRegUpdateables, IRegUpdateInternal, IRegUsFsPaths, IRegInternal {
  /* the non-updateable half of `IRegNew`. `o_type`/`o_ein`/`o_hq_country`/
   * `o_registration_number` are seeded at creation too, but a stored row may
   * predate them, so they stay optional via `IRegUpdateables`. */
  r_id: string;
  referrer?: string;
}

export const regs_sort_key = v.picklist([
  "o_name",
  "updated_at",
  "o_hq_country",
  "status",
]);
export type TRegsSortKey = v.InferOutput<typeof regs_sort_key>;

export const regs_search = v.pipe(
  v.object({
    next: v.optional(v.string()),
    query: v.optional(v.pipe(v.string(), v.maxLength(100))),
    country: v.optional(v.string()),
    start_date: v.optional(
      v.pipe(v.string(), v.isoTimestamp(), v.minValue(min_date))
    ),
    end_date: v.optional(
      v.pipe(v.string(), v.isoTimestamp(), v.maxValue(max_date))
    ),
    status: v.optional(v.union([v.literal(""), status])),
    sort_key: v.optional(regs_sort_key),
    sort_dir: v.optional(v.picklist(["asc", "desc"])),
  }),
  v.check((x) => {
    if (x.start_date && x.end_date) {
      return x.start_date <= x.end_date;
    }
    return true;
  }, "start date must be less than end date")
);

export interface IRegsSearch extends v.InferInput<typeof regs_search> {}
export interface IRegsSearchObj extends v.InferOutput<typeof regs_search> {}

/** the documents of an international applicant were reviewed: the signing page
 * sends the agreement's answers only */
export const fsa_docs_or_signer = v.union([
  fsa_docs_fv,
  $req /** signer eid */,
]);
