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
import { seed_npo } from "#/__tests__/fixtures/funds";
import {
  events_of,
  seed_partner,
  with_events_broken,
} from "#/__tests__/fixtures/partner";

vi.mock("../kit/queue", () => ({ schedule: vi.fn(async () => {}) }));
const report_error = vi.hoisted(() => vi.fn());
vi.mock("#/errors/report", () => ({ report_error }));

const { donations } = await import("../pg/schema/donation");
const { npos } = await import("../pg/schema/npo");
const { partner_events, partner_keys, partner_payments, partner_tenants } =
  await import("../pg/schema/partner");
const { create_test_db } = await import("../pg/test-utils/pglite");
const { emit_payment_event, emit_reversal_event, settle_repeat } = await import(
  "./payment-events"
);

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
        amount_usd: 50,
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
  test.each([true, false, null])(
    "its own payment carries the first one's contribution row (%s), null included",
    async (row) => {
      const { id } = await seed();
      await t.db
        .update(partner_payments)
        .set({ contribution_row: row })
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
        .select({ row: partner_payments.contribution_row })
        .from(partner_payments)
        .where(eq(partner_payments.donation_id, "don-repeat"));
      expect(repeat).toEqual({ row });
      const [first] = await t.db
        .select({ row: partner_payments.contribution_row })
        .from(partner_payments)
        .where(eq(partner_payments.donation_id, id));
      expect(first).toEqual({ row });
    }
  );
});
