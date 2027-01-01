import { addYears } from "date-fns";
import { eq } from "drizzle-orm";
import Stripe from "stripe";
import * as v from "valibot";
import { referral_id } from "#/helpers/referral";
import { report_error } from "@/errors/report";
import { resp } from "@/helpers/https";
import type { PayoutMethod } from "@/payouts";
import { msg } from "@/queue";
import type { Progress, TStatus } from "@/reg";
import { is_wired, paid_by_hand } from "@/reg/schema";
import { type IWireDetails, is_routed } from "@/reg/wire";
import { org_slug } from "@/schemas";
import { hosting_client } from "$/hosting/client";
import { get_site, reserve_site } from "$/hosting/registry";
import { enqueue, in_dedupe_window, schedule } from "$/kit/queue";
import { wise } from "$/kit/wise";
import { db } from "$/pg/db";
import { is_unique_violation } from "$/pg/errors";
import { bapp_put } from "$/pg/queries/banking";
import type { Tx } from "$/pg/queries/helpers";
import {
  project_registration_number,
  set_npo_audit_context,
} from "$/pg/queries/npo";
import { reg_update, reg_update_from } from "$/pg/queries/registration";
import { reg_wire } from "$/pg/queries/registration-wire";
import { userxnpo_put } from "$/pg/queries/user";
import { user } from "$/pg/schema/auth";
import { banking_apps } from "$/pg/schema/banking";
import { npos } from "$/pg/schema/npo";
import { npo_wire_details } from "$/pg/schema/payout";
import { sync_npo_account } from "$/stripe-connect/sync";
import { held_elsewhere, lock_acct } from "$/stripe-connect/target";

type NpoInsert = typeof npos.$inferInsert;

export type EndowContentFromReg = Pick<
  NpoInsert,
  | "active_in_countries"
  | "endow_designation"
  | "fiscal_sponsored"
  | "hq_country"
  | "kyc_donors_only"
  | "name"
  | "registration_number"
  | "url"
  | "referrer_user"
  | "referrer_npo"
  | "referrer_expiry"
  | "referral_id"
  | "stripe_account_id"
  | "payout_method"
>;

/** what `reg-updated` carries, plus the npo the approval minted: met by the
 * route's `IReg` and by a drizzle row alike */
interface IApprovedRow {
  id: string;
  /** an approval that files no bank announces none */
  o_bank_id?: string | null;
  payout_method?: PayoutMethod;
  status: TStatus | null;
  updated_at: string | null;
  status_approved_npo_id?: number | null;
}

/** the bank account filed with the application, as the notice about it names it */
const bank_added = async (npo_id: number, bank_id: string) => {
  const [bank] = await db
    .select({
      summary: banking_apps.bank_summary,
      changed_at: banking_apps.date_created,
    })
    .from(banking_apps)
    .where(eq(banking_apps.id, bank_id));
  return msg("banking-new", {
    npo_id,
    bank_id,
    bank_summary: bank?.summary ?? undefined,
    changed_at: bank?.changed_at ?? undefined,
  });
};

/** enqueues what an approval announces, for a row an approval settled: this
 * call's, or an earlier one's. inside the queue's dedupe window the repeat
 * carries the same keys (npo id+bank id+date_created; id+status+updated_at),
 * so it reaches the queue only if the first enqueue never did. past the window
 * it enqueues nothing, since the same keys would mail again. a nonprofit
 * accepted with a hosted site gets no bank notice, since it has no admin yet,
 * and its site's provision is scheduled under the same rule. anything but an
 * approved row is a conflicting state. */
export async function announce_approval(row: IApprovedRow | null) {
  const npo_id = row?.status === "03" ? row.status_approved_npo_id : null;
  if (!row || npo_id == null)
    throw resp.status(409, "registration not in review");
  if (in_dedupe_window(row.updated_at)) {
    const site = await get_site(db, npo_id);
    const hosted = !!site?.from_application;
    await enqueue(
      // a manual wire leaves the bank saved before it unused
      ...(row.o_bank_id && !hosted && !is_wired(row)
        ? [await bank_added(npo_id, row.o_bank_id)]
        : []),
      msg("reg-updated", row)
    );
    // a nonprofit approved with hosting off has no site row. sent after the
    // mails, on the same queue
    if (hosted) {
      try {
        await schedule(msg("hosted-site-provision", { npo_id }));
      } catch (err) {
        // the approval and its mails are done, and the stripe sync after this
        // runs once only: staff provision the site by hand
        report_error(err, { npo_id, during: "hosted site schedule" });
      }
    }
  }
  return npo_id;
}

/** the confirmed details as the nonprofit's own wire instructions */
const npo_wire_of = (
  npo_id: number,
  x: IWireDetails
): typeof npo_wire_details.$inferInsert => ({
  npo_id,
  account_holder: x.account_holder,
  holder_address: x.holder_address,
  account_number: x.account_number,
  currency: x.currency,
  bank_name: x.bank_name,
  bank_address: x.bank_country,
  ...(is_routed(x.bank_country)
    ? { routing_number: x.bank_code }
    : { swift_bic: x.bank_code }),
});

/** a slug a nonprofit holds by now, case aside (applications don't reserve
 * one), leaves the new nonprofit without: staff can set one in Manage, and so
 * can its own team when it has no hosted site. Runs in a savepoint, since the
 * unique violation would abort the approval's transaction. the answer is the
 * slug it now holds */
async function slug_put(
  tx: Tx,
  id: number,
  slug: string
): Promise<string | null> {
  try {
    await tx.transaction((sp) =>
      sp.update(npos).set({ slug }).where(eq(npos.id, id))
    );
    return slug;
  } catch (err) {
    if (
      is_unique_violation(err, "npos_slug_unique") ||
      is_unique_violation(err, "npos_slug_lower_idx")
    )
      return null;
    throw err;
  }
}

export const npo_new = async (
  r: NonNullable<Progress["banking"]>,
  actor?: string
) => {
  const rid = referral_id("NPO");
  const ecfr: EndowContentFromReg = {
    active_in_countries: r.o_activity_countries ?? [],
    endow_designation: r.o_designation,
    fiscal_sponsored: r.o_type !== "501c3",
    hq_country: r.o_hq_country,
    kyc_donors_only: true,
    name: r.o_name,
    registration_number:
      r.o_type === "us-model-c"
        ? project_registration_number()
        : r.o_type === "501c3"
          ? r.o_ein
          : r.o_registration_number!,
    url: r.o_website,
    referral_id: rid,
    stripe_account_id: r.o_stripe_account_id,
    // the grants run skips a manual wire, so nothing goes out before staff send it
    payout_method: paid_by_hand(r) ? "manual_wire" : "wise",
  };

  if (r.rm === "referral" && r.rm_referral_code) {
    const onboarded = new Date();
    const expiry = addYears(onboarded, 3).toISOString();
    if (r.rm_referral_code.startsWith("NPO-")) {
      ecfr.referrer_npo = r.rm_referral_code;
    } else {
      ecfr.referrer_user = r.rm_referral_code;
    }
    ecfr.referrer_expiry = expiry;
  }

  // r.r_id is the registrant email; look up their user.id for the FK
  const [registrant] = await db
    .select({ id: user.id })
    .from(user)
    .where(eq(user.email, r.r_id))
    .limit(1);
  if (!registrant) throw new Error(`user not found for email ${r.r_id}`);
  const registrant_id = registrant.id;

  ///////////// approval of new endowment /////////////
  // id is a PG IDENTITY column
  const bank =
    r.o_bank_id && r.o_bank_statement
      ? {
          id: r.o_bank_id,
          statement: r.o_bank_statement,
          wacc: await wise.v2_account(+r.o_bank_id),
        }
      : null;
  const new_endow: NpoInsert = {
    ...ecfr,
    social_media_urls: {},
    sdgs: [],
    overview_pt: "[]",
    published: false,
    hide_bg_tip: false,
    donor_address_required: false,
    fund_opt_in: true,
  };

  // the rules may have tightened since the applicant saved it
  const parsed = v.safeParse(org_slug, r.o_slug ?? "");
  const slug = parsed.success ? parsed.output : "";

  const acct = r.o_stripe_account_id;
  const acct_taken = () =>
    resp.status(
      409,
      `stripe account ${acct} is already linked to another nonprofit or application`
    );

  const approved = await db.transaction(async (tx) => {
    // copying the account onto the npo claims it, so it takes the connect
    // callback's lock, and ahead of the row lock below as the callback does:
    // the other order deadlocks against a callback on this registration
    if (acct) await lock_acct(tx, acct);

    // the claim goes first: a second approval that read "02" before this one
    // committed waits on the row lock, then finds "03" and stops before its npo
    // insert, which would otherwise surface as a unique-key 500. the row it
    // finds is announced as this one's.
    const claimed = await reg_update_from(tx, r.id, ["02"], { status: "03" });
    if (!claimed.won) return claimed.row;

    // after the claim, so a repeat approval announces rather than finding its
    // own npo holding the account. any other holder approves nothing.
    if (acct && (await held_elsewhere(acct, { kind: "reg", reg_id: r.id }, tx)))
      throw acct_taken();

    await set_npo_audit_context(tx, {
      actor,
      source: "platform:application-approve",
    });

    const [inserted] = await tx
      .insert(npos)
      .values(new_endow)
      .returning()
      .catch((err) => {
        // a duplicate written before connect claims took the lock
        if (is_unique_violation(err, "npos_stripe_account_id_unique"))
          throw acct_taken();
        throw err;
      });
    const id = Number(inserted.id);

    if (bank) {
      const now = new Date().toISOString();
      const bank_new: Parameters<typeof bapp_put>[1] = {
        id: bank.id,
        npo_id: id,
        bank_statement_url: bank.statement,
        bank_summary: bank.wacc.longAccountSummary,
        rejection_reason: "",
        status: "default",
        date_created: now,
        updated_at: now,
      };

      // a fresh npo can't own it yet: another npo does, so approve nothing
      if (!(await bapp_put(tx, bank_new))) {
        throw resp.status(409, `bank ${bank.id} is already registered`);
      }
    }
    if (is_wired(r)) {
      const wire = await reg_wire(r.id, tx);
      if (!wire?.confirmed)
        throw resp.status(409, "The applicant hasn't confirmed bank details.");
      await tx.insert(npo_wire_details).values(npo_wire_of(id, wire.confirmed));
    }
    const held_slug = slug ? await slug_put(tx, id, slug) : null;
    await userxnpo_put(tx, id, registrant_id);
    // in this transaction, so there is no moment the nonprofit exists without
    // the row that holds its admin shut until the site is ready
    if (hosting_client()) {
      await reserve_site(
        tx,
        { npo_id: id, slug: held_slug, name: r.o_name },
        { from_application: true }
      );
    }
    return reg_update(tx, r.id, { status_approved_npo_id: id });
  });

  const npo_id = await announce_approval(approved);
  // the account's events while the registration held it matched no npo and
  // were acked, so stripe won't resend them: the mirror is read here or never
  if (acct) {
    try {
      await sync_npo_account(npo_id);
    } catch (err) {
      // approved regardless: account.updated or the banking page fills it
      if (!(err instanceof Stripe.errors.StripeError)) throw err;
      report_error(err);
    }
  }
  return npo_id;
};
