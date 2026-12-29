import { asc, eq, sql } from "drizzle-orm";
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
import { logged_db } from "$/__tests__/fixtures/locks";
import {
  events_of,
  seed_partner,
  with_events_broken,
} from "$/__tests__/fixtures/partner";

const schedule = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../kit/queue", () => ({ schedule }));
const report_error = vi.hoisted(() => vi.fn());
vi.mock("@/errors/report", () => ({ report_error }));

const { donations, donation_settlements } =
  await import("../pg/schema/donation");
const { donation_disputes } = await import("../pg/schema/dispute");
const { donation_takes } = await import("../pg/schema/take");
const { dists } = await import("../pg/schema/dist");
const { payouts, settlements } = await import("../pg/schema/payout");
const { npos } = await import("../pg/schema/npo");
const { partner_events, partner_keys, partner_payments, partner_tenants } =
  await import("../pg/schema/partner");
const { create_test_db } = await import("../pg/test-utils/pglite");
const {
  emit_payment_event,
  emit_payment_updated,
  emit_payout_settled,
  emit_reversal_event,
} = await import("./payment-events");
const { availability_recover, reconcile_events } = await import("./reconcile");
const { refresh_availability } = await import("./deliver");

type Db = Parameters<typeof reconcile_events>[0];
const as_db = (x: unknown) => x as Db;

let t: Awaited<ReturnType<typeof create_test_db>>;
const db = () => as_db(t.db);

beforeAll(async () => {
  t = await create_test_db();
}, 30_000);

afterAll(async () => {
  await t?.client.close();
});

beforeEach(async () => {
  schedule.mockClear();
  report_error.mockClear();
  await t.db.delete(partner_events);
  await t.db.delete(donation_takes);
  await t.db.delete(dists);
  await t.db.delete(donation_disputes);
  await t.db.delete(payouts);
  await t.db.delete(settlements);
  await t.db.delete(partner_payments);
  await t.db.delete(partner_keys);
  await t.db.delete(partner_tenants);
  await t.db.delete(donations);
  await t.db.delete(npos);
});

const DAY = 24 * 60 * 60 * 1000;
const days_ago = (d: number) => new Date(Date.now() - d * DAY).toISOString();

let n = 0;
const seed = async (status = "intent") => {
  n += 1;
  const npo = (await seed_npo(t.db, { registration_number: `EIN-RC${n}` }))!;
  const id = `don-rc-${n}`;
  await t.db.insert(donations).values({
    id,
    upusd: 1,
    status: status as "intent",
    amount_base: 100,
    amount_tip: 0,
    amount_fee_allowance: 0,
    currency: "USD",
    frequency: "one-time",
    source: "bg-marketplace",
    via: "stripe:card",
  });
  await seed_partner(t.db, { npo_id: npo.id, donation_id: id });
  return { npo_id: npo.id, id };
};

const types = async (npo_id: number) =>
  (await events_of(t.db, npo_id)).map((e) => e.type);

/** the money change commits, and its event write fails on the server */
const settle_losing_the_event = (id: string) =>
  with_events_broken(t.db, () =>
    t.db.transaction(async (tx) => {
      await tx
        .update(donations)
        .set({ status: "settled" })
        .where(eq(donations.id, id));
      return emit_payment_event(as_db(tx), {
        donation_id: id,
        type: "payment.settled",
      });
    })
  );

describe("payment events a failed write lost", () => {
  test("a settle whose event write failed is written later, once", async () => {
    const { npo_id, id } = await seed();
    const lost = await settle_losing_the_event(id);
    expect(lost).toEqual([]);
    expect(await types(npo_id)).toEqual([]);

    const first = await reconcile_events(db());
    const again = await reconcile_events(db());

    expect(first).toBe(1);
    expect(again).toBe(0);
    expect(await events_of(t.db, npo_id)).toMatchObject([
      { type: "payment.settled", data: { id, status: "succeeded" } },
    ]);
    expect(schedule).toHaveBeenCalledTimes(1);
  });

  test("a settle that wrote its event is not written again", async () => {
    const { npo_id, id } = await seed();
    await t.db
      .update(donations)
      .set({ status: "settled" })
      .where(eq(donations.id, id));
    await emit_payment_event(db(), {
      donation_id: id,
      type: "payment.settled",
    });

    expect(await reconcile_events(db())).toBe(0);
    expect(await types(npo_id)).toEqual(["payment.settled"]);
  });

  test("a failed and an expired payment are told too, each under its own type", async () => {
    const failed = await seed("failed");
    const expired = await seed("expired");
    const cancelled = await seed("cancelled");

    await reconcile_events(db());

    expect(await events_of(t.db, failed.npo_id)).toMatchObject([
      { type: "payment.failed", data: { reason: "recovered" } },
    ]);
    expect(await events_of(t.db, expired.npo_id)).toMatchObject([
      { type: "payment.expired", data: { reason: "recovered" } },
    ]);
    // chariot's grant cancel, under the reason its live write gives
    expect(await events_of(t.db, cancelled.npo_id)).toMatchObject([
      { type: "payment.expired", data: { reason: "grant_canceled" } },
    ]);
  });

  test("a crypto failure's lost event is told payment_failed, the reason its live write gives", async () => {
    const failed = await seed("failed");
    await t.db
      .update(partner_payments)
      .set({ method: "crypto" })
      .where(eq(partner_payments.donation_id, failed.id));

    await reconcile_events(db());

    expect(await events_of(t.db, failed.npo_id)).toMatchObject([
      { type: "payment.failed", data: { reason: "payment_failed" } },
    ]);
  });

  test("a refund of a payment that never settled is told payment.failed, never payment.settled; one that settled first is told settled", async () => {
    const unsettled = await seed("refunded");
    const arrived = await seed("refunded");
    await t.db
      .update(partner_payments)
      .set({
        arrival: {
          coin: "BTC",
          coin_amount: "0.001",
          valued_by: "arrival_rate",
          repeat_of: null,
          amount: {
            gift: 9000,
            gift_fee_cover: 500,
            contribution: 400,
            contribution_fee_cover: 100,
          },
        },
      })
      .where(eq(partner_payments.donation_id, arrived.id));
    const recorded = await seed("refunded_loss");
    await t.db.insert(donation_settlements).values({
      donation_id: recorded.id,
      sttl_id: "pi_settled",
      date: "2026-11-01T00:00:00.000Z",
      currency: "USD",
      net: 95,
      fee: 5,
    });

    await reconcile_events(db());

    expect(await events_of(t.db, unsettled.npo_id)).toMatchObject([
      {
        type: "payment.failed",
        data: { status: "failed", reason: "refunded_before_settle" },
      },
    ]);
    expect(await types(arrived.npo_id)).toEqual(["payment.settled"]);
    expect(await types(recorded.npo_id)).toEqual(["payment.settled"]);
  });

  test("a voided order's lost expiry is told under the reason its live write gives", async () => {
    const voided = await seed("expired");
    await t.db
      .update(partner_payments)
      .set({ superseded_at: new Date().toISOString() })
      .where(eq(partner_payments.donation_id, voided.id));

    await reconcile_events(db());

    expect(await events_of(t.db, voided.npo_id)).toMatchObject([
      { type: "payment.expired", data: { reason: "order_voided" } },
    ]);
  });

  test("a payment still open, a donation no partner made and one older than 60 days write nothing", async () => {
    const open = await seed("intent");
    const old = await seed("settled");
    await t.db
      .update(partner_payments)
      .set({ created_at: sql`now() - interval '61 days'` })
      .where(eq(partner_payments.donation_id, old.id));
    const theirs = await seed("settled");
    await t.db
      .delete(partner_payments)
      .where(eq(partner_payments.donation_id, theirs.id));

    expect(await reconcile_events(db())).toBe(0);
    expect(await types(open.npo_id)).toEqual([]);
    expect(await types(old.npo_id)).toEqual([]);
  });
});

describe("refunds and disputes a failed write lost", () => {
  const take = (id: string, p: Record<string, unknown>) =>
    t.db.insert(donation_takes).values({
      donation_id: id,
      ref: "re_1",
      kind: "refund",
      share: 0.5,
      ...p,
    } as never);

  const reversals = async (npo_id: number) =>
    (await events_of(t.db, npo_id)).filter((e) => e.type !== "payment.settled");

  test("a refund on record is told with its share, at the provider's time", async () => {
    const { npo_id, id } = await seed("settled");
    await take(id, { ref: "re_ok", refunded_at: "2026-11-03T00:00:00.000Z" });

    await reconcile_events(db());
    await reconcile_events(db());

    const evs = await reversals(npo_id);
    expect(evs.map((e) => [e.type, e.ref])).toEqual([
      ["payment.refunded", "re_ok"],
    ]);
    // half of the $100.00 payment
    expect(evs[0].data).toMatchObject({
      kind: "refund",
      occurred_at: "2026-11-03T00:00:00.000Z",
      amount: {
        gift: 4500,
        gift_fee_cover: 250,
        contribution: 200,
        contribution_fee_cover: 50,
      },
    });
  });

  test("a failure that came before its refund is not told: the site never heard of the refund", async () => {
    const { npo_id, id } = await seed("settled");
    // the placeholder refund/failed.ts puts on record, with no event
    await take(id, { ref: "re_early", share: 1, status: "undone" });

    await reconcile_events(db());

    expect(await reversals(npo_id)).toEqual([]);
  });

  test("a refund the site was told of, then failed, is told failed with its share", async () => {
    const { npo_id, id } = await seed("settled");
    await take(id, { ref: "re_bad" });
    await reconcile_events(db());
    // the refund fails, and its event write is lost
    await t.db
      .update(donation_takes)
      .set({ status: "undone" })
      .where(eq(donation_takes.ref, "re_bad"));

    await reconcile_events(db());
    await reconcile_events(db());

    const evs = await reversals(npo_id);
    expect(evs.map((e) => [e.type, e.ref])).toEqual([
      ["payment.refunded", "re_bad"],
      ["payment.refund_failed", "re_bad"],
    ]);
    expect(evs[1].data).toMatchObject({
      kind: "refund_failed",
      amount: { gift: 4500, contribution: 200 },
    });
  });

  test.each([
    ["59 days ago, just inside the window, is told", 59, ["payment.refunded"]],
    ["61 days ago, just outside it, is not", 61, []],
  ] as const)("a refund recorded %s", async (_, days, want) => {
    const { npo_id, id } = await seed("settled");
    await take(id, {
      ref: "re_aged",
      created_at: sql`now() - make_interval(days => ${days})`,
    });

    await reconcile_events(db());

    expect((await reversals(npo_id)).map((e) => e.type)).toEqual(want);
  });

  test("a refund recorded long after its payment is still told", async () => {
    const { npo_id, id } = await seed("settled");
    await t.db
      .update(partner_payments)
      .set({ created_at: sql`now() - interval '200 days'` })
      .where(eq(partner_payments.donation_id, id));
    await emit_payment_event(db(), {
      donation_id: id,
      type: "payment.settled",
    });
    await take(id, { ref: "re_late" });

    await reconcile_events(db());

    expect((await reversals(npo_id)).map((e) => e.type)).toEqual([
      "payment.refunded",
    ]);
  });

  const dispute = (
    id: string,
    p: Partial<typeof donation_disputes.$inferInsert>
  ) =>
    t.db.insert(donation_disputes).values({
      id: "du_1",
      donation_id: id,
      status: "open",
      opened_at: days_ago(20),
      share: 1,
      fee_usd: 15,
      ...p,
    });
  /** the loss's reversal on record: the dispute's take with its chargeback */
  const chargeback = (id: string, share: number) =>
    take(id, {
      ref: "du_1",
      kind: "dispute",
      share,
      dispute_id: "du_1",
      chargeback_ref: "cb_1",
    });
  const told_opened = (id: string) =>
    emit_reversal_event(db(), {
      donation_id: id,
      type: "payment.disputed",
      kind: "dispute_opened",
      ref: "du_1",
      share: 1,
    });
  const dispute_events = async (npo_id: number) =>
    (await events_of(t.db, npo_id)).filter((e) =>
      e.type.startsWith("payment.dispute")
    );

  test.each([
    ["won", "dispute_won"],
    ["accepted", "nothing_moved"],
    ["inquiry_closed", "nothing_moved"],
  ] as const)(
    "a dispute closed %s is told as %s, after its opening",
    async (status, kind) => {
      const { npo_id, id } = await seed("settled");
      await dispute(id, { status, closed_at: days_ago(15) });

      await reconcile_events(db());
      await reconcile_events(db());

      const evs = await dispute_events(npo_id);
      expect(evs.map((e) => [e.type, e.ref])).toEqual([
        ["payment.disputed", "du_1"],
        ["payment.dispute_closed", "du_1"],
      ]);
      expect(evs[1].data).toMatchObject({ id: "du_1", kind });
      if (kind === "nothing_moved") {
        expect(evs[1].data).toMatchObject({
          reason: status,
          amount: { gift: 0, contribution: 0 },
        });
      }
    }
  );

  test("a loss is told only once its chargeback is on record, sized by the chargeback", async () => {
    const { npo_id, id } = await seed("settled");
    // the live path closes the row lost before its reversal runs
    await dispute(id, { status: "lost", closed_at: days_ago(15) });
    await take(id, {
      ref: "du_1",
      kind: "dispute",
      share: 1,
      dispute_id: "du_1",
    });

    await reconcile_events(db());
    expect((await dispute_events(npo_id)).map((e) => e.type)).toEqual([
      "payment.disputed",
    ]);

    await t.db
      .update(donation_takes)
      .set({ chargeback_ref: "cb_1", share: 0.5 })
      .where(eq(donation_takes.ref, "du_1"));
    await reconcile_events(db());
    await reconcile_events(db());

    const evs = await dispute_events(npo_id);
    expect(evs.map((e) => e.type)).toEqual([
      "payment.disputed",
      "payment.dispute_closed",
    ]);
    expect(evs[1].data).toMatchObject({
      id: "du_1",
      kind: "dispute_lost",
      amount: { gift: 4500, contribution: 200 },
    });
  });

  /** a refund fails after a dispute on its gift was lost, and none of what the
   * failure tells is written */
  const failed_after_loss = async () => {
    const { npo_id, id } = await seed("settled");
    await take(id, { ref: "re_1", share: 0.4 });
    await reconcile_events(db());
    await dispute(id, { status: "lost", closed_at: days_ago(15) });
    await chargeback(id, 1);
    await reconcile_events(db());
    await t.db
      .update(donation_takes)
      .set({ status: "undone" })
      .where(eq(donation_takes.ref, "re_1"));
    return npo_id;
  };
  const FAILED_AFTER_LOSS = [
    ["payment.refunded", { gift: 3600 }],
    ["payment.disputed", { gift: 5400 }],
    ["payment.dispute_closed", { gift: 5400 }],
    ["payment.refund_failed", { gift: 3600 }],
    ["payment.dispute_closed", { gift: 9000 }],
  ];

  test("a refund that failed after a dispute was lost is told, and the loss again with all it now takes", async () => {
    const npo_id = await failed_after_loss();

    await reconcile_events(db());
    await reconcile_events(db());

    const evs = await reversals(npo_id);
    expect(evs.map((e) => [e.type, e.data.amount])).toMatchObject(
      FAILED_AFTER_LOSS
    );
  });

  test.each(["payment.refund_failed", "payment.dispute_closed"])(
    "a failed refund and the loss told again beside it are both told later when %s can't be written",
    async (type) => {
      const npo_id = await failed_after_loss();
      await t.db.execute(
        sql.raw(
          `alter table partner_events add constraint one_lost check (type <> '${type}') not valid`
        )
      );
      try {
        expect(await reconcile_events(db())).toBe(0);
      } finally {
        await t.db.execute(
          sql`alter table partner_events drop constraint one_lost`
        );
      }

      expect(await reconcile_events(db())).toBe(2);

      const evs = await reversals(npo_id);
      expect(evs.map((e) => [e.type, e.data.amount])).toMatchObject(
        FAILED_AFTER_LOSS
      );
    }
  );

  test.each(["won", "lost", "accepted"] as const)(
    "a dispute on a gift already reversed, closed %s, is never told",
    async (status) => {
      const { npo_id, id } = await seed("settled");
      // opened with nothing left to take: no share, and no opening told
      await dispute(id, {
        status,
        closed_at: days_ago(15),
        share: null,
        fee_usd: null,
      });

      await reconcile_events(db());

      expect(await dispute_events(npo_id)).toEqual([]);
    }
  );

  test.each([
    ["59 days ago is told", 59, ["payment.disputed", "payment.dispute_closed"]],
    ["61 days ago is not", 61, ["payment.disputed"]],
  ] as const)(
    "a close the site lost after its opening was told, closed %s",
    async (_, days, want) => {
      const { npo_id, id } = await seed("settled");
      await told_opened(id);
      await dispute(id, {
        status: "won",
        opened_at: days_ago(100),
        closed_at: days_ago(days),
      });

      await reconcile_events(db());

      expect((await dispute_events(npo_id)).map((e) => e.type)).toEqual(want);
    }
  );

  test.each([
    ["59 days ago is told opened, and not closed", 59, ["payment.disputed"]],
    ["61 days ago is not told", 61, []],
  ] as const)("a dispute still open, opened %s", async (_, days, want) => {
    const { npo_id, id } = await seed("settled");
    await dispute(id, { opened_at: days_ago(days) });

    await reconcile_events(db());

    expect((await dispute_events(npo_id)).map((e) => e.type)).toEqual(want);
  });
});

describe("payout events a failed write lost", () => {
  const run = async (npo_id: number, over: Record<string, unknown> = {}) => {
    await t.db.insert(settlements).values({
      id: "tr_1",
      npo_id,
      date: new Date().toISOString(),
      amount: 100,
      sources: [],
      status: "outgoing_payment_sent",
      ...over,
    });
    await t.db.insert(payouts).values({
      id: "p-1",
      source_id: "dist-1",
      npo_id,
      source: "donation",
      date: "2026-11-01T00:00:00.000Z",
      amount: 100,
      type: "settled",
      settled_id: "tr_1",
      settled_date: "2026-11-10T00:00:00.000Z",
    });
  };

  test("a grant that settled without its event is told settled, once, with the day it settled", async () => {
    const { npo_id } = await seed();
    await run(npo_id);

    await reconcile_events(db());
    await reconcile_events(db());

    expect(await events_of(t.db, npo_id)).toMatchObject([
      {
        type: "payout.settled",
        data: {
          payout_id: "tr_1",
          amount: 10_000,
          currency: "USD",
          settled_at: "2026-11-10T00:00:00.000Z",
        },
      },
    ]);
  });

  test("a rebuilt payout.settled carries what the settlement recorded as sent, and its fee", async () => {
    const { npo_id } = await seed();
    await run(npo_id, {
      arrived_minor: 9142,
      arrived_currency: "EUR",
      fee_minor: 113,
    });

    await reconcile_events(db());

    expect(await events_of(t.db, npo_id)).toMatchObject([
      {
        type: "payout.settled",
        data: {
          amount: 10_000,
          arrived_amount: 9142,
          arrived_currency: "EUR",
          fee: 113,
        },
      },
    ]);
  });

  test("a run stored as delivered before Wise's states were kept is told settled too, once, with the day it settled", async () => {
    const { npo_id } = await seed();
    await run(npo_id, { status: "settled", amount: 62.07 });

    await reconcile_events(db());
    await reconcile_events(db());

    expect(await events_of(t.db, npo_id)).toMatchObject([
      {
        type: "payout.settled",
        data: {
          payout_id: "tr_1",
          amount: 6207,
          currency: "USD",
          settled_at: "2026-11-10T00:00:00.000Z",
        },
      },
    ]);
  });

  test("a run whose debt netted the grant to nothing is never told settled", async () => {
    const { npo_id } = await seed();
    // settle_recovered's settlement: no transfer, no event
    await run(npo_id, { amount: 0, status: "" });

    expect(await reconcile_events(db())).toBe(0);
    expect(await types(npo_id)).toEqual([]);
  });

  test("a grant returned is told returned only after settled, and a never-settled one is not told at all", async () => {
    const lost = await seed();
    await run(lost.npo_id, { status: "returned" });
    await t.db
      .update(payouts)
      .set({ type: "returned", settled_date: null })
      .where(eq(payouts.id, "p-1"));
    // the grant went back before it was ever seen settled: nothing to reverse
    await reconcile_events(db());
    expect(await types(lost.npo_id)).toEqual([]);

    // the site was told it settled; its return then lost its event
    await emit_payout_settled(db(), {
      npo_id: lost.npo_id,
      payout_id: "tr_1",
      amount_usd: 100,
      settled_at: "2026-11-10T00:00:00.000Z",
      sources: [],
    });
    await reconcile_events(db());
    await reconcile_events(db());

    expect(await events_of(t.db, lost.npo_id)).toMatchObject([
      { type: "payout.settled" },
      {
        type: "payout.returned",
        data: {
          return_id: "ret_tr_1",
          payout_id: "tr_1",
          amount: 10_000,
          currency: "USD",
        },
      },
    ]);
  });

  test("a part of a grant returned is told returned at its part of what was sent", async () => {
    const { npo_id } = await seed();
    // $90 sent for $150 of payouts; the $50 one comes back
    await run(npo_id, { status: "returned", amount: 90 });
    await t.db.insert(payouts).values({
      id: "p-2",
      source_id: "dist-2",
      npo_id,
      source: "donation",
      date: "2026-11-01T00:00:00.000Z",
      amount: 50,
      type: "returned",
      settled_id: "tr_1",
      settled_date: "2026-11-10T00:00:00.000Z",
    });
    await emit_payout_settled(db(), {
      npo_id,
      payout_id: "tr_1",
      amount_usd: 90,
      settled_at: "2026-11-10T00:00:00.000Z",
      sources: [],
    });

    await reconcile_events(db());

    expect((await events_of(t.db, npo_id))[1]).toMatchObject({
      type: "payout.returned",
      // 90 * 50 / 150
      data: { return_id: "ret_tr_1", payout_id: "tr_1", amount: 3000 },
    });
  });

  test("a nonprofit that is no partner's gets no payout event", async () => {
    const npo = (await seed_npo(t.db, { registration_number: "EIN-RCNP" }))!;
    await run(npo.id);

    expect(await reconcile_events(db())).toBe(0);
  });
});

describe("a kind that can't be read", () => {
  test("is reported, and every other kind is still written", async () => {
    const { npo_id, id } = await seed("settled");
    await t.db.insert(donation_takes).values({
      donation_id: id,
      ref: "re_1",
      kind: "refund",
      share: 0.5,
    });
    await t.db.insert(settlements).values({
      id: "tr_1",
      npo_id,
      date: new Date().toISOString(),
      amount: 100,
      sources: [],
      status: "outgoing_payment_sent",
    });
    await t.db.insert(payouts).values({
      id: "p-1",
      source_id: "dist-1",
      npo_id,
      source: "donation",
      date: "2026-11-01T00:00:00.000Z",
      amount: 100,
      type: "settled",
      settled_id: "tr_1",
      settled_date: "2026-11-10T00:00:00.000Z",
    });

    await t.db.execute(
      sql`alter table donation_disputes rename to donation_disputes_off`
    );
    try {
      expect(await reconcile_events(db())).toBe(3);
    } finally {
      await t.db.execute(
        sql`alter table donation_disputes_off rename to donation_disputes`
      );
    }

    expect(report_error).toHaveBeenCalledExactlyOnceWith(expect.any(Error), {
      where: "partner-reconcile",
      step: "disputes",
    });
    expect((await types(npo_id)).sort()).toEqual([
      "payment.refunded",
      "payment.settled",
      "payout.settled",
    ]);
  });
});

describe("availability a failed write lost", () => {
  test("a revision without its event is written by the next availability pass, once", async () => {
    const { npo_id } = await seed();
    await refresh_availability(db());
    expect(await types(npo_id)).toEqual(["availability.changed"]);
    const [first] = await events_of(t.db, npo_id);
    expect(first!.data).not.toHaveProperty("currency_options");
    // the write for this revision is lost
    await t.db.delete(partner_events);

    await refresh_availability(db());
    await refresh_availability(db());

    const written = await events_of(t.db, npo_id);
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({
      type: "availability.changed",
      data: first!.data,
    });
    expect(written[0]!.data).not.toHaveProperty("currency_options");
  });

  test("a revision that has its event writes none", async () => {
    const { npo_id } = await seed();
    await refresh_availability(db());

    expect(await availability_recover(db(), npo_id, { revision: 1 })).toEqual(
      []
    );
  });
});

/** the test db, running `before` ahead of the next transaction it opens: the
 * change that commits between a candidate read and its write */
const racing = (before: () => Promise<unknown>) => {
  let ran = false;
  return new Proxy(t.db, {
    get(target, prop, receiver) {
      if (prop !== "transaction") return Reflect.get(target, prop, receiver);
      return async (...args: Parameters<typeof target.transaction>) => {
        if (!ran) {
          ran = true;
          await before();
        }
        return target.transaction(...args);
      };
    },
  }) as unknown as Db;
};

describe("a change that commits between the read and the write", () => {
  test("a refund that failed meanwhile is not told refunded", async () => {
    const { npo_id, id } = await seed("settled");
    await t.db
      .insert(donation_takes)
      .values({ donation_id: id, ref: "re_1", kind: "refund", share: 0.5 });
    await emit_payment_event(db(), {
      donation_id: id,
      type: "payment.settled",
    });

    await reconcile_events(
      racing(() =>
        t.db
          .update(donation_takes)
          .set({ status: "undone" })
          .where(eq(donation_takes.ref, "re_1"))
      )
    );

    // the refund never took effect: nothing is told, and a later run adds none
    await reconcile_events(db());
    expect(await types(npo_id)).toEqual(["payment.settled"]);
  });

  test("a payment that settled after it failed is told settled, not failed", async () => {
    const { npo_id, id } = await seed("failed");

    await reconcile_events(
      racing(() =>
        t.db
          .update(donations)
          .set({ status: "settled" })
          .where(eq(donations.id, id))
      )
    );

    expect(await types(npo_id)).toEqual(["payment.settled"]);
  });
});

describe("payout events from facts that don't change", () => {
  const settlement = (npo_id: number, over: Record<string, unknown> = {}) =>
    t.db.insert(settlements).values({
      id: "tr_1",
      npo_id,
      date: new Date().toISOString(),
      amount: 100,
      sources: [],
      status: "returned",
      ...over,
    });
  const payout = (
    npo_id: number,
    id: string,
    over: Record<string, unknown> = {}
  ) =>
    t.db.insert(payouts).values({
      id,
      source_id: `dist-${id}`,
      npo_id,
      source: "donation",
      date: "2026-11-01T00:00:00.000Z",
      amount: 100,
      type: "returned",
      settled_id: "tr_1",
      settled_date: "2026-11-10T00:00:00.000Z",
      ...over,
    } as never);

  test("a settle event lost before the grant was returned is still rebuilt, then its return", async () => {
    const { npo_id } = await seed();
    await settlement(npo_id);
    await payout(npo_id, "p-1");

    await reconcile_events(db());

    expect(await events_of(t.db, npo_id)).toMatchObject([
      {
        type: "payout.settled",
        data: { payout_id: "tr_1", settled_at: "2026-11-10T00:00:00.000Z" },
      },
      { type: "payout.returned", data: { amount: 10_000 } },
    ]);
  });

  test("a return whose payouts were re-sent has an unknown share: it is reported, not written as zero or whole", async () => {
    const { npo_id } = await seed();
    await settlement(npo_id);
    await emit_payout_settled(db(), {
      npo_id,
      payout_id: "tr_1",
      amount_usd: 100,
      settled_at: "2026-11-10T00:00:00.000Z",
      sources: [],
    });
    // resend_returned: back to pending, the settlement cleared
    await payout(npo_id, "p-1", {
      type: "pending",
      settled_id: null,
      settled_date: null,
    });

    await reconcile_events(db());

    // not a candidate: nothing is written, whole or zero
    expect(await types(npo_id)).toEqual(["payout.settled"]);
  });

  test("returns that can't be rebuilt do not fill the batch and keep a newer one out", async () => {
    const { npo_id } = await seed();
    const old = new Date(Date.now() - 50 * 24 * 3600 * 1000).toISOString();
    const ids = Array.from({ length: 100 }, (_, i) => `old_${i}`);
    await t.db.insert(settlements).values(
      ids.map((id) => ({
        id,
        npo_id,
        date: old,
        amount: 100,
        sources: [],
        status: "returned",
      }))
    );
    // each was told settled, and its payouts have since been re-sent
    await t.db.insert(partner_events).values(
      ids.map((id, i) => ({
        id: `evt_${id}`,
        npo_id,
        seq: i + 1,
        type: "payout.settled",
        dedupe_key: `payout.settled:${id}`,
        data: {},
      }))
    );
    await t.db
      .update(partner_tenants)
      .set({ event_seq: ids.length })
      .where(eq(partner_tenants.npo_id, npo_id));
    await settlement(npo_id);
    await emit_payout_settled(db(), {
      npo_id,
      payout_id: "tr_1",
      amount_usd: 100,
      settled_at: "2026-11-10T00:00:00.000Z",
      sources: [],
    });
    await payout(npo_id, "p-1");

    await reconcile_events(db());

    expect(
      (await events_of(t.db, npo_id)).filter(
        (e) => e.type === "payout.returned"
      )
    ).toMatchObject([{ data: { return_id: "ret_tr_1", amount: 10_000 } }]);
  });

  test("a delivered run whose payouts all lost the day it settled is reported, not guessed", async () => {
    const { npo_id } = await seed();
    await settlement(npo_id, { status: "outgoing_payment_sent" });
    await payout(npo_id, "p-1", {
      type: "pending",
      settled_id: null,
      settled_date: null,
    });

    await reconcile_events(db());

    expect(await types(npo_id)).toEqual([]);
    expect(report_error).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("payout.settled can't be rebuilt"),
      }),
      expect.anything()
    );
  });

  test("a payout a loss refund took counts as returned, so the share is the whole run's", async () => {
    const { npo_id } = await seed();
    await settlement(npo_id);
    await emit_payout_settled(db(), {
      npo_id,
      payout_id: "tr_1",
      amount_usd: 100,
      settled_at: "2026-11-10T00:00:00.000Z",
      sources: [],
    });
    await payout(npo_id, "p-1", { amount: 50 });
    await payout(npo_id, "p-2", { amount: 50, type: "refunded_loss" });

    await reconcile_events(db());

    expect((await events_of(t.db, npo_id))[1]).toMatchObject({
      type: "payout.returned",
      data: { amount: 10_000 },
    });
  });
});

describe("payouts that never settled", () => {
  test("a run returned before Wise reported it sent is no candidate: nothing is written and nothing is raised", async () => {
    const { npo_id } = await seed();
    await t.db.insert(settlements).values({
      id: "tr_1",
      npo_id,
      date: new Date().toISOString(),
      amount: 100,
      sources: [],
      status: "returned",
    });
    await t.db.insert(payouts).values({
      id: "p-1",
      source_id: "dist-1",
      npo_id,
      source: "donation",
      date: "2026-11-01T00:00:00.000Z",
      amount: 100,
      type: "returned",
      settled_id: "tr_1",
    });

    expect(await reconcile_events(db())).toBe(0);
    expect(report_error).not.toHaveBeenCalled();
  });

  test("a loss reversed since the return still counts toward what came back", async () => {
    const { npo_id } = await seed();
    await t.db.insert(settlements).values({
      id: "tr_1",
      npo_id,
      date: new Date().toISOString(),
      amount: 100,
      sources: [],
      status: "returned",
    });
    for (const [id, type] of [
      ["p-1", "returned"],
      ["p-2", "refunded"],
    ] as const) {
      await t.db.insert(payouts).values({
        id,
        source_id: `dist-${id}`,
        npo_id,
        source: "donation",
        date: "2026-11-01T00:00:00.000Z",
        amount: 50,
        type,
        settled_id: "tr_1",
        settled_date: "2026-11-10T00:00:00.000Z",
      });
    }

    await reconcile_events(db());

    expect((await events_of(t.db, npo_id))[1]).toMatchObject({
      type: "payout.returned",
      data: { amount: 10_000 },
    });
  });
});

describe("a dispute opening after its close", () => {
  test("is not written once the close is on record", async () => {
    const { npo_id, id } = await seed("settled");
    await t.db.insert(donation_disputes).values({
      id: "du_1",
      donation_id: id,
      status: "won",
      opened_at: days_ago(20),
      closed_at: days_ago(15),
      share: 1,
      fee_usd: 15,
    });
    await emit_dispute_close_for(id);

    await reconcile_events(db());

    expect(
      (await types(npo_id)).filter((x) => x === "payment.disputed")
    ).toEqual([]);
  });
});

describe("the gift's locks are taken before a rebuild reads again", () => {
  test("the donation row, then its dists, are locked for update before the take is read", async () => {
    const { id } = await seed("settled");
    await t.db
      .insert(donation_takes)
      .values({ donation_id: id, ref: "re_1", kind: "refund", share: 0.5 });
    const { db: logged, queries } = logged_db(t);

    await reconcile_events(logged as never);

    // the refund step: its candidate read, then its transaction
    const from = queries.findIndex((q) => q.includes('from "donation_takes"'));
    const index_from = (pred: (q: string) => boolean, start: number) => {
      const i = queries.slice(start).findIndex(pred);
      return i < 0 ? -1 : start + i;
    };
    const lock = index_from(
      (q) => q.includes('from "donations"') && /\sfor update/.test(q),
      from + 1
    );
    const dist_lock = index_from((q) => q.includes('from "dists"'), lock + 1);
    const reread = index_from(
      (q) => q.includes('from "donation_takes"'),
      dist_lock + 1
    );
    const write = index_from(
      (q) => q.startsWith('insert into "partner_events"'),
      reread + 1
    );
    expect(from).toBeGreaterThanOrEqual(0);
    expect(lock).toBeGreaterThan(from);
    expect(dist_lock).toBeGreaterThan(lock);
    expect(reread).toBeGreaterThan(dist_lock);
    expect(write).toBeGreaterThan(reread);
  });
});

describe("payment_ids of a payout.settled", () => {
  test("are the partner's donations behind the run's distributions, not the distribution ids", async () => {
    const mine = await seed("settled");
    const theirs = await seed("settled");
    for (const [dist_id, donation_id] of [
      ["dist-a", mine.id],
      ["dist-b", theirs.id],
    ] as const) {
      await t.db.insert(dists).values({
        id: dist_id,
        donation_id,
        status: "settled",
        date_created: "2026-11-01T00:00:00.000Z",
        amount_denom: "USD",
      } as never);
    }

    await emit_payout_settled(db(), {
      npo_id: mine.npo_id,
      payout_id: "tr_9",
      amount_usd: 50,
      settled_at: "2026-11-10T00:00:00.000Z",
      sources: ["dist-a", "dist-b"],
    });

    const [ev] = await events_of(t.db, mine.npo_id);
    // the other tenant's donation is not named
    expect(ev!.data.payment_ids).toEqual([mine.id]);
  });

  test("a gift in yen is paid out in usd: the payout names the payment and states no other currency for its amount", async () => {
    const { npo_id, id } = await seed("settled");
    await t.db
      .update(partner_payments)
      .set({ currency: "JPY" })
      .where(eq(partner_payments.donation_id, id));
    await t.db
      .update(donations)
      .set({ currency: "JPY", upusd: 161.87489999 })
      .where(eq(donations.id, id));
    await t.db.insert(dists).values({
      id: "dist-yen",
      donation_id: id,
      status: "settled",
      date_created: "2026-11-01T00:00:00.000Z",
      amount_denom: "USD",
    } as never);

    await emit_payout_settled(db(), {
      npo_id,
      payout_id: "tr_yen",
      amount_usd: 58.02,
      settled_at: "2026-11-10T00:00:00.000Z",
      sources: ["dist-yen"],
    });

    const [ev] = await events_of(t.db, npo_id);
    expect(ev!.data).toMatchObject({
      amount: 5802,
      currency: "USD",
      payment_ids: [id],
    });
  });
});

describe("unsent Stripe shares (not_sent)", () => {
  const routed_share = (
    id: string,
    to_id: number,
    over: Partial<typeof dists.$inferInsert> = {}
  ) =>
    t.db.insert(dists).values({
      id: `dist-unsent-${id}`,
      donation_id: id,
      status: "settled",
      date_created: days_ago(2),
      to_id,
      amount_denom: "USD",
      net: 95,
      stripe_routed_to: "acct_1",
      ...over,
    });

  const stored_events = (npo_id: number) =>
    t.db
      .select({
        type: partner_events.type,
        dedupe_key: partner_events.dedupe_key,
        data: partner_events.data,
      })
      .from(partner_events)
      .where(eq(partner_events.npo_id, npo_id))
      .orderBy(asc(partner_events.seq));

  test("emits payment.updated with not_sent past 24h even after distributed, pushes once, and skips on rerun", async () => {
    const { npo_id, id } = await seed("settled");
    await emit_payment_event(db(), {
      donation_id: id,
      type: "payment.settled",
    });
    await routed_share(id, npo_id, { date_created: days_ago(0.5) });
    await emit_payment_updated(db(), {
      donation_id: id,
      npo_id,
      change: "distributed",
    });
    await t.db
      .update(dists)
      .set({ date_created: days_ago(2) })
      .where(eq(dists.donation_id, id));
    schedule.mockClear();

    const first = await reconcile_events(db());
    const again = await reconcile_events(db());

    expect(first).toBe(1);
    expect(again).toBe(0);
    expect(schedule).toHaveBeenCalledTimes(1);
    expect(schedule).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "partner-event",
        payload: { id: expect.stringMatching(/^evt_/) },
      })
    );
    expect(await stored_events(npo_id)).toMatchObject([
      {
        type: "payment.settled",
        dedupe_key: `payment.settled:${id}`,
      },
      {
        type: "payment.updated",
        dedupe_key: `payment.updated:distributed:${id}`,
        data: { stripe_payout: "sending" },
      },
      {
        type: "payment.updated",
        dedupe_key: `payment.updated:not_sent:${id}`,
        data: { id, status: "succeeded", stripe_payout: "not_sent" },
      },
    ]);
  });

  test("skips sending, transferred, reversed, pooled, non-partner, and over-60-day shares", async () => {
    const sending = await seed("settled");
    await emit_payment_event(db(), {
      donation_id: sending.id,
      type: "payment.settled",
    });
    await routed_share(sending.id, sending.npo_id, {
      date_created: days_ago(0.5),
    });

    const transferred = await seed("settled");
    await emit_payment_event(db(), {
      donation_id: transferred.id,
      type: "payment.settled",
    });
    await routed_share(transferred.id, transferred.npo_id, {
      stripe_transfer_id: "tr_done",
    });

    const refunded = await seed("settled");
    await emit_payment_event(db(), {
      donation_id: refunded.id,
      type: "payment.settled",
    });
    await routed_share(refunded.id, refunded.npo_id, { status: "refunded" });

    const refunded_loss = await seed("settled");
    await emit_payment_event(db(), {
      donation_id: refunded_loss.id,
      type: "payment.settled",
    });
    await routed_share(refunded_loss.id, refunded_loss.npo_id, {
      status: "refunded_loss",
    });

    const pooled = await seed("settled");
    await emit_payment_event(db(), {
      donation_id: pooled.id,
      type: "payment.settled",
    });
    await routed_share(pooled.id, pooled.npo_id, { stripe_routed_to: null });

    const non_partner = await seed("settled");
    await t.db
      .delete(partner_payments)
      .where(eq(partner_payments.donation_id, non_partner.id));
    await routed_share(non_partner.id, non_partner.npo_id);

    const aged = await seed("settled");
    await emit_payment_event(db(), {
      donation_id: aged.id,
      type: "payment.settled",
    });
    await routed_share(aged.id, aged.npo_id, {
      date_created: days_ago(61),
    });

    // delayed settlement past 24h whose `distributed` event already reported not_sent
    const already_told = await seed("settled");
    await emit_payment_event(db(), {
      donation_id: already_told.id,
      type: "payment.settled",
    });
    await routed_share(already_told.id, already_told.npo_id, {
      date_created: days_ago(3),
    });
    await emit_payment_updated(db(), {
      donation_id: already_told.id,
      npo_id: already_told.npo_id,
      change: "distributed",
    });

    // routed share belonging to a different nonprofit than the partner payment
    const other_npo = await seed("settled");
    const bystander = (await seed_npo(t.db, {
      registration_number: "EIN-RC-OTHER",
    }))!;
    await emit_payment_event(db(), {
      donation_id: other_npo.id,
      type: "payment.settled",
    });
    await routed_share(other_npo.id, bystander.id);

    // pair with one eligible share to confirm the read is live
    const due = await seed("settled");
    await emit_payment_event(db(), {
      donation_id: due.id,
      type: "payment.settled",
    });
    await routed_share(due.id, due.npo_id, { date_created: days_ago(59) });

    expect(await reconcile_events(db())).toBe(1);
    expect(await stored_events(due.npo_id)).toMatchObject([
      { type: "payment.settled" },
      {
        type: "payment.updated",
        dedupe_key: `payment.updated:not_sent:${due.id}`,
        data: { stripe_payout: "not_sent" },
      },
    ]);
    for (const s of [
      sending,
      transferred,
      refunded,
      refunded_loss,
      pooled,
      aged,
      other_npo,
    ]) {
      expect(await types(s.npo_id)).toEqual(["payment.settled"]);
    }
    expect(await stored_events(already_told.npo_id)).toMatchObject([
      { type: "payment.settled" },
      {
        type: "payment.updated",
        dedupe_key: `payment.updated:distributed:${already_told.id}`,
        data: { stripe_payout: "not_sent" },
      },
    ]);
    expect(await types(non_partner.npo_id)).toEqual([]);
  });

  test("skips a share that received a transfer between the candidate read and the locked reread", async () => {
    const { npo_id, id } = await seed("settled");
    await emit_payment_event(db(), {
      donation_id: id,
      type: "payment.settled",
    });
    await routed_share(id, npo_id);

    const count = await reconcile_events(
      racing(() =>
        t.db
          .update(dists)
          .set({ stripe_transfer_id: "tr_raced" })
          .where(eq(dists.donation_id, id))
      )
    );

    expect(count).toBe(0);
    expect(await types(npo_id)).toEqual(["payment.settled"]);
  });
});

/** a close of the dispute is on record for the gift's site, as the live win writes it */
const emit_dispute_close_for = async (donation_id: string) => {
  const { emit_dispute_close } = await import("../refund/partner-events");
  await emit_dispute_close(db(), {
    id: "du_1",
    donation_id,
    status: "won",
    share: 1,
    closed_at: "2026-11-05T00:00:00.000Z",
  });
};
