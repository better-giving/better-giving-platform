import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
} from "drizzle-orm/pg-core";
import type { PayoutMethod } from "@/payouts";
import type { IResponsibleIndividual, TOrgType } from "@/reg/schema";
import type { IWireDetails, IWireRead } from "@/reg/wire";
import { timestamptz, timestamptz_now } from "./columns";

export const registrations = pgTable(
  "registrations",
  {
    id: text("id").primaryKey(),
    r_id: text("r_id").notNull(),
    status: text("status").$type<"01" | "02" | "03" | "04">(),

    // contact (step 1)
    r_first_name: text("r_first_name"),
    r_last_name: text("r_last_name"),
    r_phone: text("r_phone"),
    r_email: text("r_email"),
    r_org_role: text("r_org_role"),
    r_org_role_other: text("r_org_role_other"),
    r_contact_number: text("r_contact_number"),

    // referral (step 1)
    rm: text("rm"),
    rm_referral_code: text("rm_referral_code"),
    rm_other: text("rm_other"),

    // org (step 2)
    o_name: text("o_name"),
    o_registration_number: text("o_registration_number"),
    o_country: text("o_country"),
    o_hq_country: text("o_hq_country"),
    o_street: text("o_street"),
    o_city: text("o_city"),
    o_state: text("o_state"),
    o_zip: text("o_zip"),
    o_designation: text("o_designation"),
    o_website: text("o_website"),
    o_sdgs: integer("o_sdgs").array(),
    o_active_in_countries: text("o_active_in_countries").array(),
    o_slug: text("o_slug"),

    // org type, chosen on the start screen (`org_types`)
    o_type: text("o_type").$type<TOrgType>(),

    // documentation (step 4)
    o_ein: text("o_ein"),
    o_legal_entity_type: text("o_legal_entity_type"),
    o_project_description: text("o_project_description"),
    r_proof_of_identity: text("r_proof_of_identity"),
    o_proof_of_reg: text("o_proof_of_reg"),
    o_fsa_signing_url: text("o_fsa_signing_url"),
    o_fsa_signed_doc_url: text("o_fsa_signed_doc_url"),
    // the anvil document-group eid `/api/anvil-doc/$eid` recognises the signed
    // agreement by. written when the etch packet is created, not when it
    // completes: the etch-complete webhook and anvil's redirect to the success
    // page race, so a record written by the webhook lands too late to serve
    // that page. nullable — see `is_fsa_doc_eid` for what stands in when it is
    // null.
    o_fsa_doc_eid: text("o_fsa_doc_eid"),
    // the anvil template the row's packet was cast from: which version of the
    // agreement it holds. a packet with none stored holds the 2024 agreement.
    o_fsa_template_eid: text("o_fsa_template_eid"),
    fsa_review_requested_at: timestamptz("fsa_review_requested_at"),
    fsa_released_at: timestamptz("fsa_released_at"),
    fsa_alerted_at: timestamptz("fsa_alerted_at"),

    // the u.s. fiscal sponsorship paths' own step. document columns hold the
    // same storage reference as `o_proof_of_reg`.
    // path a (`us-npo-no-irs-letter`); its ein is `o_ein`
    o_incorporation_state: text("o_incorporation_state"),
    o_articles_of_incorporation: text("o_articles_of_incorporation"),
    o_good_standing_cert: text("o_good_standing_cert"),
    o_ein_letter: text("o_ein_letter"),
    // path b (`us-model-c`). each person carries their government id upload
    o_responsible_individuals: jsonb("o_responsible_individuals").$type<
      IResponsibleIndividual[]
    >(),
    // the budget is an upload, or a typed amount (whole u.s. dollars for the
    // next 12 months) with its main costs
    o_budget_doc: text("o_budget_doc"),
    o_budget_amount: integer("o_budget_amount"),
    o_budget_costs: text("o_budget_costs"),
    // whose name the payout bank account must be in: the grantee's
    // `o_legal_name`, or the responsible individual named here
    o_payout_holder_name: text("o_payout_holder_name"),
    o_payout_holder_type: text("o_payout_holder_type").$type<
      "grantee" | "person"
    >(),
    // the w-9 weld for the applicant's current w-9 form: the callback
    // must accept only this weld-data eid, and it lives in its own column
    // rather than in `user.w_form`, the user's referral w-form
    o_w9_weld_eid: text("o_w9_weld_eid"),
    // when staff last sent the w-9 for signing; the agreement's is
    // `fsa_released_at`
    w9_sent_at: timestamptz("w9_sent_at"),
    // document group eid of the signed w-9
    o_w9_doc_eid: text("o_w9_doc_eid"),

    // the agreement's grantee and attachment a, u.s. fiscal sponsorship paths.
    // its registration number or ein is `o_registration_number` or `o_ein`;
    // its entity type is `o_legal_entity_type`
    o_legal_name: text("o_legal_name"),
    // u.s. state the grantee is organized in
    o_jurisdiction: text("o_jurisdiction"),
    o_project_name: text("o_project_name"),
    o_project_purpose: text("o_project_purpose"),
    o_project_activities: text("o_project_activities"),
    o_project_locations: text("o_project_locations"),
    // typed on the agreement by path a; path b's are composed from its project
    // step, and `other` writes `o_project_description` instead
    o_project_budget_summary: text("o_project_budget_summary"),
    o_project_individuals: text("o_project_individuals"),
    o_results_publication: text("o_results_publication"),

    // banking (step 5)
    o_bank_id: text("o_bank_id"),
    o_bank_statement: text("o_bank_statement"),
    // stripe connected account; no npos row exists until approval copies it there
    o_stripe_account_id: text("o_stripe_account_id"),
    /** when this registration last saved `o_stripe_account_id`. a disconnect
     * event from before it is a redelivery and leaves the account. null: the
     * account was saved before this was kept, so a disconnect still clears it */
    o_stripe_connected_at: timestamptz("o_stripe_connected_at"),
    /** staff's, never the applicant's: with `manual_wire` banking asks for a
     * bank statement (`registration_wire_details`) in place of `o_bank_id`,
     * and approval copies it to `npos.payout_method` */
    payout_method: text("payout_method")
      .$type<PayoutMethod>()
      .notNull()
      .default("wise"),
    /** when the applicant last confirmed `registration_wire_details`. kept, and
     * not used, while `payout_method` is `wise` */
    wire_confirmed_at: timestamptz("wire_confirmed_at"),

    // branding
    o_image: text("o_image"),
    o_logo: text("o_logo"),
    o_banner: text("o_banner"),
    o_overview: text("o_overview"),

    // internal
    status_rejected_reason: text("status_rejected_reason"),
    status_approved_npo_id: integer("status_approved_npo_id"),
    created_at: timestamptz("created_at"),
    updated_at: timestamptz("updated_at"),
  },
  (t) => [
    check("status_check", sql`${t.status} IN ('01','02','03','04')`),
    check(
      "registrations_payout_method_check",
      sql`${t.payout_method} IN ('wise', 'manual_wire')`
    ),
    index("registrations_r_id_status_idx").on(t.r_id, t.status, t.updated_at),
    index("registrations_status_updated_idx").on(t.status, t.updated_at),
    // the staff applications list's default order, every status: newest
    // first, a tie broken by the higher id (`regs` in queries/registration.ts)
    index("registrations_updated_at_id_idx").on(
      t.updated_at.desc(),
      t.id.desc()
    ),
    // every agreement download resolves an eid through this
    index("registrations_o_fsa_doc_eid_idx").on(t.o_fsa_doc_eid),
    // for looking up a signed w-9 by its eid
    index("registrations_o_w9_doc_eid_idx").on(t.o_w9_doc_eid),
    // pg_trgm fuzzy search index on org name + id
    index("registrations_search_trgm_idx").using(
      "gin",
      sql`(COALESCE(${t.o_name},'') || ' ' || ${t.id}) gin_trgm_ops`
    ),
  ]
);

/** the bank statement of an application staff set to manual wire, what ai read
 * in it and what the applicant confirmed. its own table keeps the account
 * number out of whole `registrations` reads */
export const registration_wire_details = pgTable("registration_wire_details", {
  registration_id: text("registration_id")
    .primaryKey()
    .references(() => registrations.id, { onDelete: "cascade" }),
  /** same storage reference format as `registrations.o_bank_statement` */
  statement_url: text("statement_url").notNull(),
  read: jsonb("read").$type<IWireRead>(),
  read_at: timestamptz("read_at"),
  name_sent: text("name_sent"),
  name_matches: boolean("name_matches"),
  confirmed: jsonb("confirmed").$type<IWireDetails>(),
  updated_at: timestamptz_now("updated_at"),
});
