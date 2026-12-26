import { eq, sql } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { seed_npo } from "$/__tests__/fixtures/funds";
import { events_of, seed_partner } from "$/__tests__/fixtures/partner";
import type { DbOrTx } from "../pg/queries/helpers";
import type { IPartnerAmount } from "../pg/schema/partner";
import type { TestDb } from "../pg/test-utils/pglite";

vi.mock("../kit/queue", () => ({ schedule: vi.fn(async () => {}) }));
const report_error = vi.hoisted(() => vi.fn());
vi.mock("@/errors/report", () => ({ report_error }));

const { donation_settlements, donations } =
  await import("../pg/schema/donation");
const { npos } = await import("../pg/schema/npo");
const { partner_events, partner_keys, partner_payments, partner_tenants } =
  await import("../pg/schema/partner");
const { donation_takes } = await import("../pg/schema/take");
const { create_test_db } = await import("../pg/test-utils/pglite");
const { take_add, take_undo } = await import("../pg/queries/take");
const { emit_reversal_event, settle_arrival, settle_repeat } =
  await import("./payment-events");

let t: TestDb;
const pg = () => t.db as unknown as DbOrTx;

beforeAll(async () => {
  t = await create_test_db();
}, 30_000);

afterAll(async () => {
  await t?.client.close();
});

beforeEach(async () => {
  report_error.mockClear();
  await t.db.delete(partner_events);
  await t.db.delete(donation_takes);
  await t.db.delete(partner_payments);
  await t.db.delete(donation_settlements);
  await t.db.delete(donations);
  await t.db.delete(partner_keys);
  await t.db.delete(partner_tenants);
  await t.db.delete(npos);
});

const parts = (
  gift: number,
  gift_fee_cover: number,
  contribution: number,
  contribution_fee_cover: number
): IPartnerAmount => ({
  gift,
  gift_fee_cover,
  contribution,
  contribution_fee_cover,
});
const ZERO = parts(0, 0, 0, 0);
const KEYS = Object.keys(ZERO) as (keyof IPartnerAmount)[];
const total_of = (a: IPartnerAmount) => KEYS.reduce((n, k) => n + a[k], 0);
const minus = (a: IPartnerAmount, b: IPartnerAmount) =>
  Object.fromEntries(KEYS.map((k) => [k, a[k] - b[k]])) as never;

const ASKED = parts(5000, 150, 750, 22);
const WHOLE = 5922;
const ID = "don-1";

const seed_donation = (id: string, d: { currency?: string; upusd?: number }) =>
  t.db.insert(donations).values({
    id,
    upusd: d.upusd ?? 1,
    status: "settled",
    amount_base: 100,
    amount_tip: 0,
    amount_fee_allowance: 0,
    currency: d.currency ?? "USD",
    frequency: "one-time",
    source: "partner-api",
    via: "stripe:card",
  });

async function seed_gift(
  g: { currency?: string; upusd?: number; method?: string } = {}
): Promise<number> {
  const npo = (await seed_npo(t.db, { registration_number: "EIN-RP" }))!;
  await seed_donation(ID, g);
  await seed_partner(t.db, {
    npo_id: npo.id,
    donation_id: ID,
    amount: ASKED,
    // a crypto donation's currency is its coin; its payment is in usd
    currency: g.method === "crypto" ? "USD" : g.currency,
    method: g.method,
  });
  return npo.id;
}

const told = async (npo_id: number) =>
  (await events_of(t.db, npo_id)).map((e) => ({
    type: e.type,
    kind: e.data.kind as string,
    amount: e.data.amount as IPartnerAmount,
    amount_usd: e.data.amount_usd as IPartnerAmount,
    currency: e.data.currency,
  }));
const last = async (npo_id: number) => (await told(npo_id)).at(-1)!;

/** a refund of `share` of the charge, on record and then told */
async function refund(ref: string, share: number, id = ID) {
  await take_add(pg(), { donation_id: id, ref, kind: "refund", share });
  await emit_reversal_event(pg(), {
    donation_id: id,
    type: "payment.refunded",
    kind: "refund",
    ref,
    share,
  });
}

async function refund_fails(ref: string, share: number) {
  await take_undo(pg(), ID, ref);
  await emit_reversal_event(pg(), {
    donation_id: ID,
    type: "payment.refund_failed",
    kind: "refund_failed",
    ref,
    share,
  });
}

async function dispute_opens(ref: string, share: number) {
  await take_add(pg(), {
    donation_id: ID,
    ref,
    kind: "dispute",
    dispute_id: ref,
    share,
  });
  await emit_reversal_event(pg(), {
    donation_id: ID,
    type: "payment.disputed",
    kind: "dispute_opened",
    ref,
    share,
  });
}

const dispute_closes = (
  ref: string,
  share: number,
  kind: "dispute_won" | "dispute_lost" | "nothing_moved"
) =>
  emit_reversal_event(pg(), {
    donation_id: ID,
    type: "payment.dispute_closed",
    kind,
    ref,
    share,
  });

const EUR = { currency: "EUR", upusd: 0.93423 };
const EUR_USD = parts(5351, 161, 803, 24);
const JPY = { currency: "JPY", upusd: 161.87489999 };
const JPY_USD = parts(3088, 93, 463, 14);
const KWD = { currency: "KWD", upusd: 0.30785 };
const KWD_USD = parts(16243, 487, 2436, 71);

describe("refunds end the gift at zero in both currencies", () => {
  test.each([
    [EUR, EUR_USD],
    [JPY, JPY_USD],
    [KWD, KWD_USD],
    [{ currency: "USD", upusd: 1 }, ASKED],
  ])("a full refund of a gift in $currency is the gift", async (g, usd) => {
    const npo_id = await seed_gift(g);

    await refund("re_1", 1);

    expect(await told(npo_id)).toEqual([
      {
        type: "payment.refunded",
        kind: "refund",
        amount: ASKED,
        amount_usd: usd,
        currency: g.currency,
      },
    ]);
  });

  test("three partial refunds: the last takes what is left", async () => {
    const npo_id = await seed_gift(EUR);

    for (const [i, n] of [2000, 2000, 1922].entries()) {
      await refund(`re_${i}`, n / WHOLE);
    }

    expect(await told(npo_id)).toMatchObject([
      { amount: parts(1689, 51, 253, 7), amount_usd: parts(1808, 55, 271, 8) },
      { amount: parts(1688, 51, 253, 8), amount_usd: parts(1806, 54, 271, 8) },
      { amount: parts(1623, 48, 244, 7), amount_usd: parts(1737, 52, 261, 8) },
    ]);
  });

  test.each([
    [EUR, EUR_USD],
    [JPY, JPY_USD],
    [KWD, KWD_USD],
    [{ currency: "USD", upusd: 1 }, ASKED],
  ])("three thirds of a gift in $currency", async (g, usd) => {
    const npo_id = await seed_gift(g);

    for (const [i, n] of [1974, 1973, 1975].entries()) {
      await refund(`re_${i}`, n / WHOLE);
    }

    const events = await told(npo_id);
    expect(events.map((e) => total_of(e.amount))).toEqual([1974, 1973, 1975]);
    expect(events.reduce((n, e) => minus(n, e.amount), ASKED)).toEqual(ZERO);
    expect(events.reduce((n, e) => minus(n, e.amount_usd), usd)).toEqual(ZERO);
    for (const e of events) {
      expect(Math.min(...Object.values(e.amount_usd))).toBeGreaterThanOrEqual(
        0
      );
      if (g.currency === "USD") expect(e.amount_usd).toEqual(e.amount);
    }
  });

  test("a refund that failed gives back exactly its parts, and the next takes them again", async () => {
    const npo_id = await seed_gift(EUR);
    await refund("re_1", 2000 / WHOLE);
    await refund("re_2", 3922 / WHOLE);
    const [first, second] = await told(npo_id);

    await refund_fails("re_1", 2000 / WHOLE);
    expect(await last(npo_id)).toEqual({
      ...first,
      type: "payment.refund_failed",
      kind: "refund_failed",
    });

    await refund("re_3", 2000 / WHOLE);
    const third = await last(npo_id);
    expect(third).toMatchObject({
      amount: minus(ASKED, second!.amount),
      amount_usd: minus(EUR_USD, second!.amount_usd),
    });
  });

  test("a refund told before its gift had usd parts counts as usd", async () => {
    const npo_id = await seed_gift();
    await refund("re_1", 0.5);
    await t.db
      .update(partner_events)
      .set({ data: sql`${partner_events.data} - 'amount_usd'` });
    const [first] = await told(npo_id);

    await refund("re_2", 0.5);

    const rest = minus(ASKED, first!.amount);
    expect(await last(npo_id)).toMatchObject({
      amount: rest,
      amount_usd: rest,
    });
  });

  test("a refund whose event was pruned still counts", async () => {
    const npo_id = await seed_gift(EUR);
    await refund("re_1", 2000 / WHOLE);
    const [first] = await told(npo_id);
    await t.db.delete(partner_events);
    await t.db
      .update(donation_takes)
      .set({ created_at: sql`now() - interval '100 days'` });

    await refund("re_2", 3922 / WHOLE);

    expect(await last(npo_id)).toMatchObject({
      amount: minus(ASKED, first!.amount),
      amount_usd: minus(EUR_USD, first!.amount_usd),
    });
  });

  test("two refunds recorded at once are each told, the second taking what the first left", async () => {
    const npo_id = await seed_gift(JPY);
    const shares = { re_1: 1000 / WHOLE, re_2: 4922 / WHOLE };
    for (const [ref, share] of Object.entries(shares)) {
      await take_add(pg(), { donation_id: ID, ref, kind: "refund", share });
    }

    for (const [ref, share] of Object.entries(shares)) {
      await emit_reversal_event(pg(), {
        donation_id: ID,
        type: "payment.refunded",
        kind: "refund",
        ref,
        share,
      });
    }

    const events = await told(npo_id);
    expect(events.map((e) => total_of(e.amount))).toEqual([1000, 4922]);
    expect(events.reduce((n, e) => minus(n, e.amount_usd), JPY_USD)).toEqual(
      ZERO
    );
  });
});

describe("a dispute", () => {
  test("won: its close gives back exactly what its opening took", async () => {
    const npo_id = await seed_gift(JPY);
    await refund("re_1", 1000 / WHOLE);
    await dispute_opens("dp_1", 4922 / WHOLE);
    const [first, opened] = await told(npo_id);
    expect(opened).toMatchObject({
      kind: "dispute_opened",
      amount: minus(ASKED, first!.amount),
      amount_usd: minus(JPY_USD, first!.amount_usd),
    });

    await take_undo(pg(), ID, "dp_1");
    await dispute_closes("dp_1", 4922 / WHOLE, "dispute_won");

    expect(await last(npo_id)).toEqual({
      ...opened,
      type: "payment.dispute_closed",
      kind: "dispute_won",
    });
  });

  test("lost: its close states its opening's parts, and the gift is at zero", async () => {
    const npo_id = await seed_gift(EUR);
    await refund("re_1", 2000 / WHOLE);
    await dispute_opens("dp_1", 3922 / WHOLE);
    const [first, opened] = await told(npo_id);

    await t.db
      .update(donation_takes)
      .set({ chargeback_ref: "cb_1" })
      .where(eq(donation_takes.ref, "dp_1"));
    await dispute_closes("dp_1", 3922 / WHOLE, "dispute_lost");

    const lost = await last(npo_id);
    expect(lost).toEqual({
      ...opened,
      type: "payment.dispute_closed",
      kind: "dispute_lost",
    });
    expect(minus(minus(EUR_USD, first!.amount_usd), lost.amount_usd)).toEqual(
      ZERO
    );
  });

  test("a claim's refund that lands while the dispute is open is the whole refund", async () => {
    const npo_id = await seed_gift(EUR);
    await dispute_opens("dp_1", 1);

    await refund("re_1", 1);
    expect(await last(npo_id)).toMatchObject({
      kind: "refund",
      amount: ASKED,
      amount_usd: EUR_USD,
    });

    await take_undo(pg(), ID, "dp_1");
    await dispute_closes("dp_1", 1, "nothing_moved");
    expect(await last(npo_id)).toMatchObject({
      kind: "nothing_moved",
      amount: ZERO,
      amount_usd: ZERO,
    });
  });
});

describe("a crypto gift is refunded as it settled, not as it was asked", () => {
  const deposit = (usd: number) => ({
    coin: "BTC",
    coin_amount: "0.001",
    usd,
    valued_by: "arrival_rate" as const,
  });
  const COIN = { currency: "BTC", upusd: 0.0000125, method: "crypto" };

  test.each([
    ["more", 80.01],
    ["less", 41.37],
  ])("%s arrived than was asked", async (_, usd) => {
    const npo_id = await seed_gift(COIN);
    await settle_arrival(pg(), { donation_id: ID, ...deposit(usd) });
    const settled = await last(npo_id);
    expect(total_of(settled.amount)).toBe(Math.round(usd * 100));
    expect(settled.amount).not.toEqual(ASKED);

    await refund("re_1", 0.25);
    const part = await last(npo_id);
    expect(total_of(part.amount)).toBe(Math.round(usd * 25));
    expect(part.amount_usd).toEqual(part.amount);

    await refund("re_2", 0.75);
    expect(await last(npo_id)).toMatchObject({
      amount: minus(settled.amount, part.amount),
    });
  });

  test.each([80.01, 41.37])(
    "a full refund of $%d states the parts payment.settled did",
    async (usd) => {
      const npo_id = await seed_gift(COIN);
      await settle_arrival(pg(), { donation_id: ID, ...deposit(usd) });
      const settled = await last(npo_id);

      await refund("re_1", 1);

      expect((await last(npo_id)).amount).toEqual(settled.amount);
    }
  );

  test("a second deposit is refunded on its own, and the first keeps its parts", async () => {
    const npo_id = await seed_gift(COIN);
    await settle_arrival(pg(), { donation_id: ID, ...deposit(80.01) });
    const first = await last(npo_id);
    await seed_donation("don-2", COIN);
    await settle_repeat(pg(), {
      donation_id: "don-2",
      repeat_of: ID,
      ...deposit(12.34),
    });
    const second = await last(npo_id);
    expect(total_of(second.amount)).toBe(1234);

    await refund("re_2", 1, "don-2");
    expect((await last(npo_id)).amount).toEqual(second.amount);
    await refund("re_1", 1);
    expect((await last(npo_id)).amount).toEqual(first.amount);
  });
});
