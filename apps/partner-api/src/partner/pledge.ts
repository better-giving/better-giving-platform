import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { resp } from "@/helpers/https";
import { msg } from "@/queue";
import { enqueue } from "$/kit/queue";
import {
  PLEDGE_METHODS,
  type PaymentRequest,
  type PledgeMethod,
} from "$/partner/payment-schema";
import { type FieldError, problem } from "$/partner/problem";
import type { Db } from "$/pg/db";
import { type IPartnerPledge, partner_payments } from "$/pg/schema/partner";

type PledgeRequest = PaymentRequest & { method: PledgeMethod };

/** what a pledge's body gets wrong that its schema can't say */
export function pledge_refusal(req: PledgeRequest): FieldError | null {
  const { gift, contribution, gift_fee_cover, contribution_fee_cover } =
    req.amount;
  if (gift_fee_cover + contribution_fee_cover > 0) {
    return { path: "amount", message: "This method has no fee to cover." };
  }
  if (req.method !== "stock") {
    return gift > 0
      ? null
      : { path: "amount.gift", message: "Must be more than 0." };
  }
  if (gift + contribution > 0) {
    return {
      path: "amount",
      message: "A stock gift is in shares: send 0 for every part.",
    };
  }
  if (!req.stock) {
    return { path: "stock", message: "Required for a stock gift." };
  }
  const { shares, contribution_shares } = req.stock;
  if (contribution_shares === undefined) return null;
  const path = "stock.contribution_shares";
  if (!req.contribution_offered) {
    return { path, message: "The form did not offer a contribution." };
  }
  return Number(contribution_shares) < Number(shares)
    ? null
    : { path, message: "Must be less than `shares`, which includes it." };
}

/** the pledge as its answer keeps it. `req` has passed `pledge_refusal` */
export function to_pledge(
  req: PledgeRequest,
  fallback_reference: string
): IPartnerPledge {
  const reference = req.reference ?? fallback_reference;
  if (req.method !== "stock") {
    const amount_minor = req.amount.gift + req.amount.contribution;
    return req.method === "check"
      ? { method: "check", reference, amount_minor }
      : {
          method: "ira_qcd",
          reference,
          amount_minor,
          ...(req.custodian && { custodian: req.custodian }),
        };
  }
  const { ticker = "", shares = "", contribution_shares } = req.stock ?? {};
  return {
    method: "stock",
    reference,
    ticker,
    shares,
    ...(contribution_shares && { contribution_shares }),
  };
}

/** `POST /payments/{id}/told`: the donor mailed the pledge, or asked their
 * broker or custodian to send it. the request that stamps it mails staff, and a
 * repeat answers the first one's time */
export async function tell_pledge(
  db: Db,
  npo_id: number,
  id: string
): Promise<Response> {
  const pledge = and(
    eq(partner_payments.npo_id, npo_id),
    eq(partner_payments.donation_id, id),
    inArray(partner_payments.method, [...PLEDGE_METHODS]),
    isNotNull(partner_payments.response)
  );
  const told_at = { told_at: partner_payments.told_at };
  const told = await db.transaction(async (tx) => {
    const [stamped] = await tx
      .update(partner_payments)
      .set({ told_at: new Date().toISOString() })
      .where(and(pledge, isNull(partner_payments.told_at)))
      .returning(told_at);
    if (!stamped) {
      const [before] = await tx
        .select(told_at)
        .from(partner_payments)
        .where(pledge);
      return before;
    }
    // before the commit: a mail that can't be queued takes the stamp with it,
    // so the site's retry sends it
    await enqueue(msg("pledge-told", { id }));
    return stamped;
  });
  if (!told?.told_at) return problem("not_found");
  return resp.json({ id, told_at: new Date(told.told_at).toISOString() }, 200, {
    "cache-control": "no-store",
  });
}
