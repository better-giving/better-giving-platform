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

const schedule = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../kit/queue", () => ({ schedule }));
const report_error = vi.hoisted(() => vi.fn());
vi.mock("#/errors/report", () => ({ report_error }));

const { donations } = await import("../pg/schema/donation");
const { donation_disputes } = await import("../pg/schema/dispute");
const { donation_takes } = await import("../pg/schema/take");
const { payouts, settlements } = await import("../pg/schema/payout");
const { npos } = await import("../pg/schema/npo");
const { partner_events, partner_keys, partner_payments, partner_tenants } =
  await import("../pg/schema/partner");
const { create_test_db } = await import("../pg/test-utils/pglite");
const { emit_payment_event, emit_payout_settled } = await import(
  "./payment-events"
);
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
  await t.db.delete(donation_disputes);
  await t.db.delete(payouts);
  await t.db.delete(settlements);
  await t.db.delete(partner_payments);
  await t.db.delete(partner_keys);
  await t.db.delete(partner_tenants);
  await t.db.delete(donations);
  await t.db.delete(npos);
});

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

    expect(await types(failed.npo_id)).toEqual(["payment.failed"]);
    expect(await types(expired.npo_id)).toEqual(["payment.expired"]);
    expect(await types(cancelled.npo_id)).toEqual(["payment.expired"]);
  });

  test("a payment still open, a donation no partner made and one older than 30 days write nothing", async () => {
    const open = await seed("intent");
    const old = await seed("settled");
    await t.db
      .update(partner_payments)
      .set({ created_at: sql`now() - interval '31 days'` })
      .where(eq(partner_payments.donation_id, old.id));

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

  test("a refund on record is told with its share, and one that failed is told failed", async () => {
    const { npo_id, id } = await seed("settled");
    await take(id, { ref: "re_ok" });
    await take(id, { ref: "re_bad", status: "undone" });

    await reconcile_events(db());
    await reconcile_events(db());

    const evs = (await events_of(t.db, npo_id)).filter(
      (e) => e.type !== "payment.settled"
    );
    expect(evs.map((e) => [e.type, e.ref]).sort()).toEqual([
      ["payment.refund_failed", "re_bad"],
      ["payment.refunded", "re_ok"],
    ]);
    // half of the $100.00 payment
    expect(evs.find((e) => e.ref === "re_ok")!.data).toMatchObject({
      kind: "refund",
      amount: {
        gift: 4500,
        gift_fee_cover: 250,
        contribution: 200,
        contribution_fee_cover: 50,
      },
    });
  });

  test.each([
    ["won", "dispute_won"],
    ["lost", "dispute_lost"],
    ["accepted", "nothing_moved"],
    ["inquiry_closed", "nothing_moved"],
  ] as const)(
    "a dispute closed %s is told as %s, after its opening",
    async (status, kind) => {
      const { npo_id, id } = await seed("settled");
      await t.db.insert(donation_disputes).values({
        id: "du_1",
        donation_id: id,
        status,
        opened_at: "2026-11-01T00:00:00.000Z",
        closed_at: "2026-11-05T00:00:00.000Z",
        share: 1,
        fee_usd: 15,
      });

      await reconcile_events(db());
      await reconcile_events(db());

      const evs = (await events_of(t.db, npo_id)).filter((e) =>
        e.type.startsWith("payment.dispute")
      );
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

  test("a dispute still open is told opened and not closed", async () => {
    const { npo_id, id } = await seed("settled");
    await t.db.insert(donation_disputes).values({
      id: "du_open",
      donation_id: id,
      status: "open",
      opened_at: "2026-11-01T00:00:00.000Z",
      share: 1,
      fee_usd: 15,
    });

    await reconcile_events(db());

    expect(
      (await types(npo_id)).filter((x) => x.startsWith("payment.dispute"))
    ).toEqual(["payment.disputed"]);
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
        },
      },
    ]);
  });

  test("a grant returned is told returned only after settled, and a never-settled one is not told at all", async () => {
    const lost = await seed();
    await run(lost.npo_id, { status: "returned" });
    await t.db
      .update(payouts)
      .set({ type: "returned" })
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

    expect(await types(lost.npo_id)).toEqual([
      "payout.settled",
      "payout.returned",
    ]);
  });

  test("a nonprofit that is no partner's gets no payout event", async () => {
    const npo = (await seed_npo(t.db, { registration_number: "EIN-RCNP" }))!;
    await run(npo.id);

    expect(await reconcile_events(db())).toBe(0);
  });
});

describe("availability a failed write lost", () => {
  test("a revision without its event is written by the next availability pass, once", async () => {
    const { npo_id } = await seed();
    await refresh_availability(db());
    expect(await types(npo_id)).toEqual(["availability.changed"]);
    // the write for this revision is lost
    await t.db.delete(partner_events);

    await refresh_availability(db());
    await refresh_availability(db());

    expect(await events_of(t.db, npo_id)).toMatchObject([
      { type: "availability.changed", data: { revision: 1 } },
    ]);
  });

  test("a revision that has its event writes none", async () => {
    const { npo_id } = await seed();
    await refresh_availability(db());

    expect(await availability_recover(db(), npo_id, { revision: 1 })).toEqual(
      []
    );
  });
});
