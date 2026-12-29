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
import {
  events_of,
  seed_partner,
  with_events_broken,
} from "$/__tests__/fixtures/partner";

vi.mock("../kit/queue", () => ({ schedule: vi.fn(async () => {}) }));
const report_error = vi.hoisted(() => vi.fn());
vi.mock("@/errors/report", () => ({ report_error }));

const { dists } = await import("../pg/schema/dist");
const { donation_settlements, donations } =
  await import("../pg/schema/donation");
const { npos } = await import("../pg/schema/npo");
const { owed_amounts } = await import("../pg/schema/owed");
const { partner_events, partner_keys, partner_payments, partner_tenants } =
  await import("../pg/schema/partner");
const { create_test_db } = await import("../pg/test-utils/pglite");
const {
  emit_payment_event,
  emit_payment_updated,
  emit_reversal_event,
  settle_repeat,
} = await import("./payment-events");
const { payment_of } = await import("./payment-read");

type Db = Parameters<typeof emit_payment_event>[0];
const as_db = (x: unknown) => x as Db;

let t: Awaited<ReturnType<typeof create_test_db>>;

beforeAll(async () => {
  t = await create_test_db();
}, 30_000);

afterAll(async () => {
  await t?.client.close();
});

beforeEach(async () => {
  report_error.mockClear();
  await t.db.delete(partner_events);
  await t.db.delete(partner_payments);
  await t.db.delete(partner_keys);
  await t.db.delete(partner_tenants);
  await t.db.delete(dists);
  await t.db.delete(owed_amounts);
  await t.db.delete(donations);
  await t.db.delete(npos);
});

let n = 0;
const seed = async () => {
  n += 1;
  const npo = (await seed_npo(t.db, { registration_number: `EIN-PE${n}` }))!;
  const id = `don-pe-${n}`;
  await t.db.insert(donations).values({
    id,
    upusd: 1,
    status: "intent",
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

const status_of = async (id: string) =>
  (await t.db.select().from(donations).where(eq(donations.id, id)))[0].status;

/** the money change a webhook commits, with the event written last in the
 * same transaction */
const settle_with = (
  id: string,
  emit: (tx: Db) => Promise<unknown[]>
): Promise<unknown[]> =>
  t.db.transaction(async (tx) => {
    await tx
      .update(donations)
      .set({ status: "settled" })
      .where(eq(donations.id, id));
    return emit(as_db(tx));
  });

describe("an event failure never rolls back the money change", () => {
  test("a payment event writes with the settle, once", async () => {
    const { npo_id, id } = await seed();
    const emit = (tx: Db) =>
      emit_payment_event(tx, { donation_id: id, type: "payment.settled" });

    const first = await settle_with(id, emit);
    const again = await settle_with(id, emit);

    expect(first).toHaveLength(1);
    expect(again).toEqual([]);
    expect(await status_of(id)).toBe("settled");
    const events = await events_of(t.db, npo_id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "payment.settled",
      data: { id, status: "succeeded", currency: "USD" },
    });
  });

  test("the event insert fails on the server inside the transaction: the settle still commits", async () => {
    const { npo_id, id } = await seed();

    const msgs = await with_events_broken(t.db, () =>
      settle_with(id, (tx) =>
        emit_payment_event(tx, { donation_id: id, type: "payment.settled" })
      )
    );

    // the statement failed on the server (relation missing), which aborts a
    // transaction with no savepoint around it; the commit below proves it had one
    expect(msgs).toEqual([]);
    expect(report_error).toHaveBeenCalled();
    expect(await status_of(id)).toBe("settled");
    expect(await events_of(t.db, npo_id)).toEqual([]);
  });

  test("the lookup of the partner payment fails on the server: the settle still commits", async () => {
    const { id } = await seed();
    await t.db.execute(
      sql`alter table partner_payments rename to partner_payments_off`
    );
    let msgs: unknown[];
    try {
      msgs = await settle_with(id, (tx) =>
        emit_reversal_event(tx, {
          donation_id: id,
          type: "payment.refunded",
          kind: "refund",
          ref: "re_1",
        })
      );
    } finally {
      await t.db.execute(
        sql`alter table partner_payments_off rename to partner_payments`
      );
    }

    expect(msgs).toEqual([]);
    expect(report_error).toHaveBeenCalled();
    expect(await status_of(id)).toBe("settled");
  });

  test("a donation no partner made writes nothing and changes nothing", async () => {
    const npo = (await seed_npo(t.db, { registration_number: "EIN-NONP" }))!;
    await t.db.insert(donations).values({
      id: "don-plain",
      upusd: 1,
      status: "intent",
      amount_base: 10,
      amount_tip: 0,
      amount_fee_allowance: 0,
      currency: "USD",
      frequency: "one-time",
      source: "bg-marketplace",
      via: "stripe:card",
    });

    const msgs = await settle_with("don-plain", (tx) =>
      emit_payment_event(tx, {
        donation_id: "don-plain",
        type: "payment.settled",
      })
    );

    expect(msgs).toEqual([]);
    expect(await status_of("don-plain")).toBe("settled");
    expect(await events_of(t.db, npo.id)).toEqual([]);
  });
});

describe("reversal events", () => {
  test("a partial refund takes its share of the four parts and reads back under its id", async () => {
    const { npo_id, id } = await seed();

    await settle_with(id, (tx) =>
      emit_reversal_event(tx, {
        donation_id: id,
        type: "payment.refunded",
        kind: "refund",
        ref: "re_half",
        share: 0.5,
      })
    );

    const [ev] = await events_of(t.db, npo_id);
    expect(ev.ref).toBe("re_half");
    expect(ev.data).toMatchObject({
      id: "re_half",
      payment_id: id,
      kind: "refund",
      currency: "USD",
      amount: {
        gift: 4500,
        gift_fee_cover: 250,
        contribution: 200,
        contribution_fee_cover: 50,
      },
    });
  });

  test("a dispute's opening and close share one id, and a repeat adds nothing", async () => {
    const { npo_id, id } = await seed();
    const dispute =
      (
        type: "payment.disputed" | "payment.dispute_closed",
        kind: "dispute_opened" | "dispute_lost"
      ) =>
      (tx: Db) =>
        emit_reversal_event(tx, {
          donation_id: id,
          type,
          kind,
          ref: "dp_1",
          dedupe: `${type}:dp_1`,
        });

    await settle_with(id, dispute("payment.disputed", "dispute_opened"));
    await settle_with(id, dispute("payment.disputed", "dispute_opened"));
    await settle_with(id, dispute("payment.dispute_closed", "dispute_lost"));

    const events = await events_of(t.db, npo_id);
    expect(events.map((e) => [e.type, e.ref])).toEqual([
      ["payment.disputed", "dp_1"],
      ["payment.dispute_closed", "dp_1"],
    ]);
  });
});

describe("a repeat deposit to a partner payment's address", () => {
  const GIFT_URL = "https://hope.better.giving/gift/tok_1";

  test.each([true, false, null])(
    "its own payment carries the first one's gift page and contribution row (%s), null included",
    async (row) => {
      const { id } = await seed();
      await t.db
        .update(partner_payments)
        .set({ contribution_row: row, gift_url: GIFT_URL })
        .where(eq(partner_payments.donation_id, id));
      // the repeat deposit's own donation, written before it settles
      await t.db.insert(donations).values({
        id: "don-repeat",
        upusd: 1,
        status: "intent",
        amount_base: 100,
        amount_tip: 0,
        amount_fee_allowance: 0,
        currency: "USD",
        frequency: "one-time",
        source: "bg-marketplace",
        via: "stripe:card",
      });

      await t.db.transaction(async (tx) => {
        await settle_repeat(as_db(tx), {
          donation_id: "don-repeat",
          repeat_of: id,
          coin: "btc",
          coin_amount: "0.001",
          usd: 50,
          valued_by: "arrival_rate",
        });
      });

      const [repeat] = await t.db
        .select({
          row: partner_payments.contribution_row,
          gift_url: partner_payments.gift_url,
        })
        .from(partner_payments)
        .where(eq(partner_payments.donation_id, "don-repeat"));
      expect(repeat).toEqual({ row, gift_url: GIFT_URL });
      const [first] = await t.db
        .select({ row: partner_payments.contribution_row })
        .from(partner_payments)
        .where(eq(partner_payments.donation_id, id));
      expect(first).toEqual({ row });
    }
  );
});

/** the nonprofit's share of the gift, as distribution writes it */
const distribute = (
  id: string,
  to_id: number,
  share: Partial<typeof dists.$inferInsert> = {}
) =>
  t.db.insert(dists).values({
    id: `dist-${id}-${to_id}`,
    donation_id: id,
    status: "settled",
    date_created: new Date().toISOString(),
    to_id,
    amount_denom: "USD",
    net: 95,
    alloc: { cash: 60, liq: 30, lock: 10 },
    ...share,
  });

const split_of = async (npo_id: number, id: string) => {
  const p = await payment_of(as_db(t.db), npo_id, id);
  return { allocation: p?.allocation, stripe_payout: p?.stripe_payout };
};

describe("the nonprofit's share on the payment", () => {
  test("shows the net in USD and its split once the gift is distributed", async () => {
    const { npo_id, id } = await seed();
    await settle_with(id, async () => []);
    expect(await payment_of(as_db(t.db), npo_id, id)).toMatchObject({
      net_usd: null,
      fees_usd: null,
      allocation: null,
      stripe_payout: null,
    });

    await distribute(id, npo_id, { net: 94.9875 });

    expect(await payment_of(as_db(t.db), npo_id, id)).toMatchObject({
      net_usd: "94.9875",
      allocation: { grants_pct: 60, savings_pct: 30, investments_pct: 10 },
      stripe_payout: null,
    });
  });

  test("another nonprofit's share of the gift is not this payment's", async () => {
    const { npo_id, id } = await seed();
    const other = (await seed_npo(t.db, { registration_number: "EIN-PEX" }))!;
    await settle_with(id, async () => []);
    await distribute(id, other.id, { fee_base: 1.5 });

    expect(await payment_of(as_db(t.db), npo_id, id)).toMatchObject({
      net_usd: null,
      fees_usd: null,
      allocation: null,
      stripe_payout: null,
    });
  });

  test.each<
    [string, Partial<typeof dists.$inferInsert>, Record<string, unknown>]
  >([
    [
      "a sponsored nonprofit's fees, processing taken from its share",
      { fee_base: 1.5, fee_fsa: 2.9, fee_processing: 3.2025, fee_allowance: 0 },
      {
        base: "1.5",
        fiscal_sponsorship: "2.9",
        processing: "3.2025",
        processing_covered_by_donor: false,
      },
    ],
    [
      "a processing fee the donor covered, still stated",
      { fee_base: 1.5, fee_fsa: 0, fee_processing: 3.2, fee_allowance: 3.5 },
      {
        base: "1.5",
        fiscal_sponsorship: "0",
        processing: "3.2",
        processing_covered_by_donor: true,
      },
    ],
    [
      "zeros for a share with no fees stored",
      {},
      {
        base: "0",
        fiscal_sponsorship: "0",
        processing: "0",
        processing_covered_by_donor: false,
      },
    ],
  ])("states the share's fees: %s", async (_, share, fees_usd) => {
    const { npo_id, id } = await seed();
    await distribute(id, npo_id, share);

    const payment = await payment_of(as_db(t.db), npo_id, id);

    expect(payment?.fees_usd).toEqual(fees_usd);
  });

  const DAY = 24 * 60 * 60 * 1000;
  test.each([
    ["sending", { date_created: new Date().toISOString() }],
    [
      "not_sent",
      { date_created: new Date(Date.now() - 2 * DAY).toISOString() },
    ],
    ["paid", { stripe_transfer_id: "tr_1" }],
    ["reversed", { stripe_transfer_id: "tr_1", status: "refunded" as const }],
  ])(
    "a share routed to the nonprofit's Stripe account reads %s, with no split",
    async (kind, share) => {
      const { npo_id, id } = await seed();
      await distribute(id, npo_id, {
        stripe_routed_to: "acct_1",
        alloc: { cash: 100, liq: 0, lock: 0 },
        ...share,
      });

      expect(await split_of(npo_id, id)).toEqual({
        allocation: null,
        stripe_payout: kind,
      });
    }
  );

  test.each([
    // the nonprofit still owes the refund Stripe left in its account
    ["kept", "refunded", {}],
    [
      "repaid",
      "refunded",
      { recovered_usd: 95, recovered_at: new Date().toISOString() },
    ],
    // a cancelled duplicate made no refund, so its owed row leaves nothing
    // owed back
    ["reversed", "cancelled", {}],
  ])(
    "a refunded routed share Stripe could not take back reads %s",
    async (kind, donation_status, settled) => {
      const { npo_id, id } = await seed();
      await t.db
        .update(donations)
        .set({ status: donation_status })
        .where(eq(donations.id, id));
      await distribute(id, npo_id, {
        stripe_routed_to: "acct_1",
        stripe_transfer_id: "tr_1",
        status: "refunded",
        alloc: { cash: 100, liq: 0, lock: 0 },
      });
      await t.db.insert(owed_amounts).values({
        donation_id: id,
        npo_id,
        source: "refund",
        source_ref: `re_${id}`,
        recorded_at: new Date().toISOString(),
        received_usd: 95,
        ...settled,
      });

      expect(await split_of(npo_id, id)).toEqual({
        allocation: null,
        stripe_payout: kind,
      });
    }
  );
});

describe("payment.updated", () => {
  const stored_events_of = (npo_id: number) =>
    t.db
      .select({
        type: partner_events.type,
        dedupe_key: partner_events.dedupe_key,
        data: partner_events.data,
      })
      .from(partner_events)
      .where(eq(partner_events.npo_id, npo_id))
      .orderBy(asc(partner_events.seq));

  const updated = (
    id: string,
    npo_id: number,
    change: "distributed" | "transferred" | "repaid" | "not_sent"
  ) =>
    t.db.transaction((tx) =>
      emit_payment_updated(as_db(tx), { donation_id: id, npo_id, change })
    );

  test("states the payment with its share, once per change", async () => {
    const { npo_id, id } = await seed();
    await settle_with(id, async () => []);
    await distribute(id, npo_id, { stripe_routed_to: "acct_1" });

    expect(await updated(id, npo_id, "distributed")).toHaveLength(1);
    expect(await updated(id, npo_id, "distributed")).toEqual([]);
    await t.db
      .update(dists)
      .set({ stripe_transfer_id: "tr_1" })
      .where(eq(dists.donation_id, id));
    expect(await updated(id, npo_id, "transferred")).toHaveLength(1);

    const events = await events_of(t.db, npo_id);
    expect(
      events.map((e) => [
        e.type,
        (e.data as { stripe_payout: string }).stripe_payout,
      ])
    ).toEqual([
      ["payment.updated", "sending"],
      ["payment.updated", "paid"],
    ]);
    expect(events[0].data).toMatchObject({
      id,
      status: "succeeded",
      allocation: null,
    });
  });

  test("emits repaid under its own key after distributed and transferred, once", async () => {
    const { npo_id, id } = await seed();
    await settle_with(id, async () => []);
    await distribute(id, npo_id, { stripe_routed_to: "acct_1" });
    expect(await updated(id, npo_id, "distributed")).toHaveLength(1);
    await t.db
      .update(dists)
      .set({ stripe_transfer_id: "tr_1" })
      .where(eq(dists.donation_id, id));
    expect(await updated(id, npo_id, "transferred")).toHaveLength(1);

    await t.db
      .update(donations)
      .set({ status: "refunded" })
      .where(eq(donations.id, id));
    await t.db
      .update(dists)
      .set({ status: "refunded" })
      .where(eq(dists.donation_id, id));
    await t.db.insert(owed_amounts).values({
      donation_id: id,
      npo_id,
      source: "refund",
      source_ref: `re_${id}`,
      recorded_at: new Date().toISOString(),
      received_usd: 95,
      recovered_usd: 95,
      recovered_at: new Date().toISOString(),
    });

    expect(await updated(id, npo_id, "repaid")).toHaveLength(1);
    expect(await updated(id, npo_id, "repaid")).toEqual([]);

    const events = await stored_events_of(npo_id);
    expect(
      events.map((e) => [
        e.type,
        e.dedupe_key,
        (e.data as { stripe_payout: string | null }).stripe_payout,
      ])
    ).toEqual([
      ["payment.updated", `payment.updated:distributed:${id}`, "sending"],
      ["payment.updated", `payment.updated:transferred:${id}`, "paid"],
      ["payment.updated", `payment.updated:repaid:${id}`, "repaid"],
    ]);
  });

  test("writes nothing for repaid while the share is still kept or pooled, without burning the key", async () => {
    const kept = await seed();
    await t.db
      .update(donations)
      .set({ status: "refunded" })
      .where(eq(donations.id, kept.id));
    await distribute(kept.id, kept.npo_id, {
      stripe_routed_to: "acct_1",
      stripe_transfer_id: "tr_kept",
      status: "refunded",
    });
    await t.db.insert(owed_amounts).values({
      donation_id: kept.id,
      npo_id: kept.npo_id,
      source: "refund",
      source_ref: `re_${kept.id}`,
      recorded_at: new Date().toISOString(),
      received_usd: 95,
    });

    const pooled = await seed();
    await settle_with(pooled.id, async () => []);
    await distribute(pooled.id, pooled.npo_id);

    expect(await updated(kept.id, kept.npo_id, "repaid")).toEqual([]);
    expect(await stored_events_of(kept.npo_id)).toEqual([]);
    expect(await updated(pooled.id, pooled.npo_id, "repaid")).toEqual([]);
    expect(await stored_events_of(pooled.npo_id)).toEqual([]);

    // once recovered, the earlier refused call did not burn the dedupe key
    await t.db
      .update(owed_amounts)
      .set({ recovered_usd: 95, recovered_at: new Date().toISOString() })
      .where(eq(owed_amounts.donation_id, kept.id));
    expect(await updated(kept.id, kept.npo_id, "repaid")).toHaveLength(1);
    expect(await stored_events_of(kept.npo_id)).toMatchObject([
      {
        type: "payment.updated",
        dedupe_key: `payment.updated:repaid:${kept.id}`,
        data: { stripe_payout: "repaid" },
      },
    ]);
  });

  test("emits not_sent under its own key after distributed, once", async () => {
    const DAY = 24 * 60 * 60 * 1000;
    const { npo_id, id } = await seed();
    await settle_with(id, async () => []);
    await distribute(id, npo_id, {
      stripe_routed_to: "acct_1",
      date_created: new Date().toISOString(),
    });
    expect(await updated(id, npo_id, "distributed")).toHaveLength(1);

    await t.db
      .update(dists)
      .set({ date_created: new Date(Date.now() - 2 * DAY).toISOString() })
      .where(eq(dists.donation_id, id));

    expect(await updated(id, npo_id, "not_sent")).toHaveLength(1);
    expect(await updated(id, npo_id, "not_sent")).toEqual([]);

    const events = await stored_events_of(npo_id);
    expect(
      events.map((e) => [
        e.type,
        e.dedupe_key,
        (e.data as { stripe_payout: string | null }).stripe_payout,
      ])
    ).toEqual([
      ["payment.updated", `payment.updated:distributed:${id}`, "sending"],
      ["payment.updated", `payment.updated:not_sent:${id}`, "not_sent"],
    ]);
  });

  test("writes nothing for not_sent while the share is still sending or paid, without burning the key", async () => {
    const DAY = 24 * 60 * 60 * 1000;
    const sending = await seed();
    await settle_with(sending.id, async () => []);
    await distribute(sending.id, sending.npo_id, {
      stripe_routed_to: "acct_1",
      date_created: new Date().toISOString(),
    });

    const paid = await seed();
    await settle_with(paid.id, async () => []);
    await distribute(paid.id, paid.npo_id, {
      stripe_routed_to: "acct_1",
      stripe_transfer_id: "tr_paid",
      date_created: new Date(Date.now() - 2 * DAY).toISOString(),
    });

    expect(await updated(sending.id, sending.npo_id, "not_sent")).toEqual([]);
    expect(await stored_events_of(sending.npo_id)).toEqual([]);
    expect(await updated(paid.id, paid.npo_id, "not_sent")).toEqual([]);
    expect(await stored_events_of(paid.npo_id)).toEqual([]);

    // once past the sending window, the earlier refused call did not burn the key
    await t.db
      .update(dists)
      .set({ date_created: new Date(Date.now() - 2 * DAY).toISOString() })
      .where(eq(dists.donation_id, sending.id));
    expect(await updated(sending.id, sending.npo_id, "not_sent")).toHaveLength(
      1
    );
    expect(await stored_events_of(sending.npo_id)).toMatchObject([
      {
        type: "payment.updated",
        dedupe_key: `payment.updated:not_sent:${sending.id}`,
        data: { stripe_payout: "not_sent" },
      },
    ]);
  });

  test("another nonprofit's share of a partner's gift writes nothing", async () => {
    const { npo_id, id } = await seed();
    const other = (await seed_npo(t.db, { registration_number: "EIN-PEY" }))!;
    await distribute(id, other.id);

    expect(await updated(id, other.id, "distributed")).toEqual([]);
    expect(await events_of(t.db, npo_id)).toEqual([]);
  });
});

describe("the payment's date", () => {
  const SETTLED = "2026-12-31T23:30:00.000Z";
  const REFUNDED = "2027-01-04T10:00:00.000Z";

  const dated = async (npo_id: number, id: string) =>
    (await payment_of(as_db(t.db), npo_id, id))?.occurred_at;
  const move = (id: string, status: "settled" | "refunded", at: string) =>
    t.db
      .update(donations)
      .set({ status, updated_at: at })
      .where(eq(donations.id, id));
  const settlement = (id: string) =>
    t.db.insert(donation_settlements).values({
      donation_id: id,
      sttl_id: `pi-${id}`,
      date: SETTLED,
      currency: "USD",
      net: 97,
      fee: 3,
    });

  test("is when it was last changed until it settles", async () => {
    const { npo_id, id } = await seed();
    await t.db
      .update(donations)
      .set({ updated_at: "2026-12-30T08:00:00.000Z" })
      .where(eq(donations.id, id));

    expect(await dated(npo_id, id)).toBe("2026-12-30T08:00:00.000Z");
  });

  test("is its settlement's once settled, and a refund leaves it", async () => {
    const { npo_id, id } = await seed();
    await move(id, "settled", "2027-01-01T00:05:00.000Z");
    await settlement(id);
    expect(await dated(npo_id, id)).toBe(SETTLED);

    await move(id, "refunded", REFUNDED);

    expect(await payment_of(as_db(t.db), npo_id, id)).toMatchObject({
      status: "refunded",
      occurred_at: SETTLED,
    });
  });

  test("an event sent after the refund carries the gift's date, and the refund its own", async () => {
    const { npo_id, id } = await seed();
    await settlement(id);
    await move(id, "refunded", REFUNDED);

    await emit_payment_event(as_db(t.db), {
      donation_id: id,
      type: "payment.settled",
    });
    await emit_reversal_event(as_db(t.db), {
      donation_id: id,
      type: "payment.refunded",
      kind: "refund",
      ref: "re_1",
      occurred_at: REFUNDED,
    });

    expect(await events_of(t.db, npo_id)).toMatchObject([
      { type: "payment.settled", data: { occurred_at: SETTLED } },
      { type: "payment.refunded", data: { occurred_at: REFUNDED } },
    ]);
  });
});
