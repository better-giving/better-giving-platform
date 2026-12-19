import { href } from "react-router";
import { referred_by } from "#/.server/referrals";
import { config } from "#/routes/admin.$id.referrals/config";
import { absolute, usd_minor } from "$/connector/money";
import { no_store } from "$/partner/dashboard/page";
import { earning_row } from "$/partner/dashboard/rows";
import { partner_route } from "$/partner/gate";
import { open_member } from "$/partner/member-gate";
import { problem } from "$/partner/problem";
import { db } from "$/pg/db";
import { npo_default_bapp } from "$/pg/queries/banking";
import { referrer_donations } from "$/pg/queries/dist";
import { npo_get } from "$/pg/queries/npo";
import { payout_ltd_get, pending_earnings } from "$/pg/queries/referrer";
import type { Route } from "./+types/api.partner.v1.dashboard_.referrals";

const NONE = {
  referral_id: null,
  referral_link: null,
  referred: [],
  pending_minor: 0,
  payout_to_summary: null,
  paid_minor: 0,
  payout_minimum_minor: null,
  recent_earnings: [],
};

/** the referrals page: the nonprofit's referral id and link, the nonprofits
 * it referred, what it earned and was paid, and its four latest earnings.
 * everything is empty until it is issued an id */
export const loader = partner_route(
  async ({ request, context }: Route.LoaderArgs) => {
    const m = await open_member(db, request, "read", context);
    if (m instanceof Response) return m;

    const npo = await npo_get(m.npo_id);
    const rid = npo?.referral_id;
    if (!npo || !rid) return no_store(NONE);

    const [pending, referreds, earnings, bank, paid] = await Promise.all([
      pending_earnings(rid),
      referred_by(rid),
      referrer_donations(rid, { limit: 4 }),
      npo_default_bapp(npo.id),
      payout_ltd_get(rid),
    ]);
    return no_store({
      referral_id: rid,
      referral_link: absolute(`${href("/register")}?referrer=${rid}`),
      referred: referreds.map((r) => ({
        id: r.id,
        name: r.name,
        until: r.up_until || null,
        total_minor: usd_minor(r.ltd),
      })),
      pending_minor: usd_minor(pending),
      payout_to_summary: bank?.bank_summary ?? null,
      paid_minor: usd_minor(paid),
      // the page shows the threshold beside a default bank only
      payout_minimum_minor: bank ? usd_minor(config.pay_min) : null,
      recent_earnings: earnings.items.map(earning_row),
    });
  }
);

export const action = partner_route(async () => problem("not_found"));
