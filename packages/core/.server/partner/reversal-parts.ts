import { and, desc, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "../pg/queries/helpers";
import { type ITake, takes_of } from "../pg/queries/take";
import { type IPartnerAmount, partner_events } from "../pg/schema/partner";
import { REBUILD_MS, restate_amount, whole_of } from "./events";

/** the same parts in the payment's currency and in usd cents */
export interface IParts {
  amount: IPartnerAmount;
  amount_usd: IPartnerAmount;
}

const NONE: IPartnerAmount = {
  gift: 0,
  gift_fee_cover: 0,
  contribution: 0,
  contribution_fee_cover: 0,
};

export const no_parts = (): IParts => ({
  amount: { ...NONE },
  amount_usd: { ...NONE },
});

const part_wise = (f: (k: keyof IPartnerAmount) => number): IPartnerAmount => ({
  gift: f("gift"),
  gift_fee_cover: f("gift_fee_cover"),
  contribution: f("contribution"),
  contribution_fee_cover: f("contribution_fee_cover"),
});

/** `a` less `b`, never under zero */
const less = (a: IPartnerAmount, b: IPartnerAmount) =>
  part_wise((k) => Math.max(0, a[k] - b[k]));

/** `total` minor units out of what is `left` of the payment `whole`. each part
 * leaves in usd what it leaves in its own currency, at the gift's own rate, so
 * the one that empties the first empties the second */
function take(whole: IParts, left: IParts, total: number): IParts {
  const amount = restate_amount(left.amount, total);
  const kept = less(left.amount, amount);
  return {
    amount,
    amount_usd: less(
      left.amount_usd,
      part_wise((k) =>
        whole.amount[k] === 0
          ? 0
          : Math.round((whole.amount_usd[k] * kept[k]) / whole.amount[k])
      )
    ),
  };
}

/** the parts of each reversal of the payment a site was told, under its id, as
 * its newest event states them */
async function told_parts(
  tx: DbOrTx,
  npo_id: number,
  payment_id: string,
  refs: string[]
): Promise<Map<string, IParts>> {
  const rows = await tx
    .select({ ref: partner_events.ref, data: partner_events.data })
    .from(partner_events)
    .where(
      and(eq(partner_events.npo_id, npo_id), inArray(partner_events.ref, refs))
    )
    .orderBy(desc(partner_events.seq));
  const told = new Map<string, IParts>();
  for (const { ref, data } of rows) {
    if (!ref || told.has(ref) || data.payment_id !== payment_id) continue;
    const amount = data.amount as IPartnerAmount;
    // an event with no usd parts was written for a payment in usd
    const amount_usd = (data.amount_usd as IPartnerAmount) ?? amount;
    told.set(ref, { amount, amount_usd });
  }
  return told;
}

/** the ids a take's events can be under: a chargeback on record before its
 * dispute was filed is told under the dispute's id */
const refs_of = (t: ITake): string[] =>
  t.dispute_id ? [t.dispute_id, t.ref] : [t.ref];

/** what is left of the payment, and of the whole charge, after `takes` */
function after(whole: IParts, takes: ITake[], told: Map<string, IParts>) {
  const size = whole_of(whole.amount);
  let left = whole;
  let share = 0;
  for (const t of takes) {
    const ref = refs_of(t).find((x) => told.has(x));
    // one never told takes its own parts when it is. past the time a lost event
    // is rebuilt its event may have been pruned: it was told its share
    if (!ref && Date.now() - new Date(t.created_at).getTime() < REBUILD_MS) {
      continue;
    }
    const gone = ref
      ? told.get(ref)!
      : take(whole, whole, Math.round(size * t.share));
    left = {
      amount: less(left.amount, gone.amount),
      amount_usd: less(left.amount_usd, gone.amount_usd),
    };
    share += t.share;
  }
  return { left, share };
}

/**
 * the parts of `whole` a reversal of `share` of the charge takes, out of what
 * the refunds and disputes the site was told of, and that still count, have
 * left. the one that brings the shares to the whole charge takes all that is
 * left, so the payment ends at zero in both currencies.
 *
 * shares can pass the whole charge: a claim's refund lands while its dispute is
 * still open, and that dispute's close gives its own parts back, so an open
 * dispute is then left out. one still past it takes its share of the whole.
 *
 * a reversal already told keeps its parts while its size is the same, and one
 * that is `undone` (a refund that failed, a dispute won) gives back exactly
 * what it was told to take
 */
export async function reversal_parts(
  tx: DbOrTx,
  r: {
    npo_id: number;
    donation_id: string;
    ref: string;
    share: number;
    undone: boolean;
    whole: IParts;
  }
): Promise<IParts> {
  const others = (await takes_of(tx, r.donation_id)).filter(
    (t) => t.status === "active" && !refs_of(t).includes(r.ref)
  );
  const told = await told_parts(tx, r.npo_id, r.donation_id, [
    r.ref,
    ...others.flatMap(refs_of),
  ]);
  const own = told.get(r.ref);
  if (own && r.undone) return own;

  const size = whole_of(r.whole.amount);
  const is_open = (t: ITake) => t.kind === "dispute" && !t.chargeback_ref;
  const { left, share } = [others, others.filter((t) => !is_open(t)), []]
    .map((takes) => after(r.whole, takes, told))
    .find((x) => Math.round(size * (x.share + r.share)) <= size) ?? {
    left: r.whole,
    share: 0,
  };
  const rest = whole_of(left.amount);
  const total =
    Math.round(size * (share + r.share)) === size
      ? rest
      : Math.min(rest, Math.round(size * r.share));
  return own && whole_of(own.amount) === total
    ? own
    : take(r.whole, left, total);
}
