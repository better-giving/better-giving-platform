import { and, eq } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import type { Pay } from "$/payouts/settle";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const report_error = vi.hoisted(() => vi.fn());
const send_alert = vi.hoisted(() => vi.fn());
const deductions = vi.hoisted(() => ({ on: false }));
const schedule = vi.hoisted(() => vi.fn(async (..._msgs: unknown[]) => {}));
const transfer_get = vi.hoisted(() =>
  vi.fn(
    async (
      id: number
    ): Promise<{
      id: number;
      status?: string;
      targetAccount?: number;
      sourceValue?: number;
      sourceCurrency?: string;
      targetValue?: number;
      targetCurrency?: string;
    }> => ({
      id,
      status: "funds_refunded",
      targetAccount: 555,
    })
  )
);

vi.mock("@/errors/report", () => ({ report_error }));
vi.mock("$/env", () => ({
  stage: "test",
  get owed_deductions() {
    return deductions.on;
  },
}));
// before every gift here, so a row a run may net once its notice is sent
vi.mock("@/terms", async (io) => ({
  ...(await io<typeof import("@/terms")>()),
  TERMS_RECOVERY_FROM: "2026-01-01",
  TERMS_POSTED: "",
}));
vi.mock("$/kit/queue", () => ({
  schedule,
}));
vi.mock("$/kit/wise", () => ({ wise: { transfer_get } }));
vi.mock("$/kit/slack", () => ({
  aws_monitor: { send_alert },
  fiat_monitor: { send_alert: vi.fn() },
}));
vi.mock("$/pg/db", () => ({
  db: new Proxy(
    {},
    {
      get(_, prop) {
        const real = test_db.current?.db;
        if (!real) throw new Error("test_db not initialized");
        return (real as any)[prop];
      },
    }
  ),
}));

const { poll_wise_returns, return_settlement } =
  await import("$/payouts/wise-return");
const { settle_npo_payouts } = await import("$/payouts/settle");
const { partner_events, partner_tenants } = await import("$/pg/schema/partner");
const { events_of, with_events_broken } =
  await import("$/__tests__/fixtures/partner");
const { reconcile_events } = await import("$/partner/reconcile");
const { emit_payout_settled } = await import("$/partner/payment-events");

/** the site was told the grant settled: what a return is only sent after */
const told_settled = (npo_id: number, payout_id: string) =>
  emit_payout_settled(db() as never, {
    npo_id,
    payout_id,
    amount_usd: 100,
    settled_at: "2026-11-11T12:00:00.000Z",
    sources: [],
  });
const { dists_for_refund } = await import("$/pg/queries/dist");
const { process_refund } = await import("$/refund/process");
const { owed_for_donation } = await import("$/pg/queries/owed");
const { dists } = await import("$/pg/schema/dist");
const { bal_txs } = await import("$/pg/schema/bal-tx");
const { donations } = await import("$/pg/schema/donation");
const { loss_logs, rev_logs } = await import("$/pg/schema/revenue");
const { owed_amounts, owed_entries, owed_notices } =
  await import("$/pg/schema/owed");
const { create_test_db } = await import("$/pg/test-utils/pglite");
const { banking_apps } = await import("$/pg/schema/banking");
const { npos } = await import("$/pg/schema/npo");
const { payouts, settlements } = await import("$/pg/schema/payout");

const db = () => test_db.current!.db;

const RECIPIENT = "777";

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  report_error.mockReset();
  send_alert.mockReset();
  schedule.mockClear();
  deductions.on = false;
  await db().delete(bal_txs);
  await db().delete(loss_logs);
  await db().delete(owed_amounts);
  await db().delete(rev_logs);
  await db().delete(payouts);
  await db().delete(dists);
  await db().delete(donations);
  await db().delete(settlements);
  await db().delete(banking_apps);
  await db().delete(npos);
});

async function seed_npo(cash: number) {
  const [npo] = await db()
    .insert(npos)
    .values({
      registration_number: "EIN-RETURN",
      name: "Return Test NPO",
      endow_designation: "Charity",
      overview_pt: "[]",
      hq_country: "United States",
      cash,
    })
    .returning();
  return { id: npo!.id, name: npo!.name, payout_minimum: 50 };
}

async function seed_payout(npo_id: number, id: string, amount: number) {
  await db()
    .insert(payouts)
    .values({
      id,
      source_id: `dist-${id}`,
      npo_id,
      source: "donation",
      date: "2026-09-01T00:00:00.000Z",
      amount,
      type: "pending",
    });
}

/** a settled donation whose one dist owes its cash share through payout `id` */
async function seed_donation_payout(
  npo_id: number,
  id: string,
  amount: number
) {
  const don = `don-${id}`;
  const dist = `dist-${id}`;
  await db().insert(donations).values({
    id: don,
    upusd: 1,
    status: "settled",
    amount_base: amount,
    amount_tip: 0,
    amount_fee_allowance: 0,
    currency: "USD",
    frequency: "one-time",
    source: "bg-marketplace",
    via: "stripe:card",
    created_at: "2026-10-23T16:00:00.000Z",
  });
  await db()
    .insert(dists)
    .values({
      id: dist,
      donation_id: don,
      status: "settled",
      date_created: "2026-09-01T00:00:00.000Z",
      to_id: npo_id,
      to_name: "npo",
      amount,
      amount_denom: "USD",
      net: amount,
      fee_base: 0,
      fee_fsa: 0,
      fee_processing: 0,
      alloc: { liq: 0, lock: 0, cash: 100 },
    });
  await db()
    .insert(rev_logs)
    .values({
      id: `rev-${id}`,
      date: "2026-09-01T00:00:00.000Z",
      donation_id: dist,
      npo_id,
      type: "base-fee",
      gross: 1,
      commission: 0,
      revenue: 1,
      status: "final",
    });
  await seed_payout(npo_id, id, amount);
  return { don };
}

/** a gift refunded after its grant went out, the npo owing `usd` on it */
async function seed_owed(npo_id: number, donation_id: string, usd: number) {
  await db().insert(donations).values({
    id: donation_id,
    created_at: "2026-08-01T00:00:00.000Z",
    upusd: 1,
    status: "refunded_loss",
    amount_base: usd,
    amount_tip: 0,
    amount_fee_allowance: 0,
    currency: "USD",
    frequency: "one-time",
    source: "bg-marketplace",
    via: "stripe:card",
  });
  const [owed] = await db()
    .insert(owed_amounts)
    .values({
      donation_id,
      npo_id,
      source: "refund",
      source_ref: `re_${donation_id}`,
      recorded_at: "2026-09-15T00:00:00.000Z",
      received_usd: usd,
    })
    .returning({ id: owed_amounts.id });
  await db().insert(owed_notices).values({
    owed_id: owed!.id,
    kind: "recorded",
    created_at: "2026-09-15T00:00:00.000Z",
    sent_at: "2026-09-15T00:00:00.000Z",
  });
}

/** the donor's refund, as it lands on a payout in flight or already settled */
const refund = async (donation_id: string) =>
  process_refund(donation_id, await dists_for_refund(donation_id), {
    form_id: null,
    program_id: null,
    alert_from: "test",
    source: "refund",
    source_ref: "re_1",
  });

let next_transfer = 9000;

/** a grants run that sends the npo's pending `ids` through wise and settles;
 * `in_flight` runs while the transfer is out */
async function sent(
  npo: Awaited<ReturnType<typeof seed_npo>>,
  ids: string[],
  in_flight?: () => Promise<unknown>
) {
  const transfer_id = ++next_transfer;
  const pay = vi.fn<Pay>(async () => {
    await in_flight?.();
    return transfer_id;
  });
  const res = await settle_npo_payouts(npo, ids, { ref_key: RECIPIENT, pay });
  expect(res.status).toBe("settled");
  // wise delivering it: the poll's job (`wise-delivery.test.ts`), done here so
  // a return meets the payouts as a delivered run leaves them
  await db()
    .update(payouts)
    .set({
      type: "settled",
      settled_date: new Date().toISOString(),
      message: null,
    })
    .where(
      and(
        eq(payouts.settled_id, String(transfer_id)),
        eq(payouts.type, "processing")
      )
    );
  return String(transfer_id);
}

const payout_types = async () =>
  Object.fromEntries(
    (
      await db().select({ id: payouts.id, type: payouts.type }).from(payouts)
    ).map((r) => [r.id, r.type])
  );

const npo_cash = async (id: number) =>
  (await db().select({ cash: npos.cash }).from(npos).where(eq(npos.id, id)))[0]
    ?.cash;

const status_of = async (id: string) =>
  (
    await db()
      .select({ status: settlements.status })
      .from(settlements)
      .where(eq(settlements.id, id))
  )[0]?.status;

const entries = async () =>
  (await db().select().from(owed_entries))
    .map((e) => ({ kind: e.kind, reason: e.reason, ref: e.ref, usd: e.usd }))
    .sort((a, b) => a.ref.localeCompare(b.ref) || a.kind.localeCompare(b.kind));

/** the ids the tenant's events were stored under, as the push names them */
const event_ids = async (npo_id: number, type: string) =>
  (
    await db()
      .select({ id: partner_events.id })
      .from(partner_events)
      .where(
        and(
          eq(partner_events.npo_id, npo_id),
          eq(partner_events.type, type as never)
        )
      )
  ).map((r) => r.id);

describe("return_settlement", () => {
  describe("a partner nonprofit is told its grant came back", () => {
    const RETURNED_AT = "2026-11-12T12:00:00.000Z";
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(RETURNED_AT) });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    test("the whole grant, in minor units, under the return's own id, when the day was seen", async () => {
      const npo = await seed_npo(500);
      await seed_payout(npo.id, "p-1", 60);
      await seed_payout(npo.id, "p-2", 40);
      await db()
        .insert(partner_tenants)
        .values({ npo_id: npo.id, event_secret: "not-used-here" });
      const transfer = await sent(npo, ["p-1", "p-2"]);
      await told_settled(npo.id, transfer);
      // what the site's push could read when it was sent
      let stored_at_push: string[] = [];
      schedule.mockImplementationOnce(async () => {
        stored_at_push = await event_ids(npo.id, "payout.returned");
      });

      await return_settlement(transfer);
      const again = await return_settlement(transfer);

      const returned_events = (await events_of(db(), npo.id)).filter(
        (e) => e.type === "payout.returned"
      );
      expect(returned_events).toEqual([
        {
          type: "payout.returned",
          ref: null,
          data: {
            return_id: `ret_${transfer}`,
            payout_id: transfer,
            amount: 10_000,
            currency: "USD",
            returned_at: RETURNED_AT,
          },
        },
      ]);
      // the repeat stops before the emit, so the single event is that early return's doing, not the dedupe key's
      expect(again).toEqual({ status: "already_returned" });
      // pushed once, for the stored event, and only once it was committed
      const [id] = await event_ids(npo.id, "payout.returned");
      expect(schedule).toHaveBeenCalledTimes(1);
      expect(schedule).toHaveBeenCalledWith(
        expect.objectContaining({ id: "partner-event", payload: { id } })
      );
      expect(stored_at_push).toEqual([id]);
    });

    test("a return commits when its event can't be written, and the partner sweep writes the event later, once", async () => {
      const npo = await seed_npo(500);
      await seed_payout(npo.id, "p-1", 100);
      await db()
        .insert(partner_tenants)
        .values({ npo_id: npo.id, event_secret: "not-used-here" });
      const transfer = await sent(npo, ["p-1"]);
      await told_settled(npo.id, transfer);

      const res = await with_events_broken(db(), () =>
        return_settlement(transfer)
      );

      expect(res).toMatchObject({ status: "returned", credited: 100 });
      expect(await npo_cash(npo.id)).toBe(500);
      expect(await payout_types()).toEqual({ "p-1": "returned" });
      expect((await events_of(db(), npo.id)).map((e) => e.type)).toEqual([
        "payout.settled",
      ]);
      expect(report_error).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ where: "partner-event" })
      );
      expect(schedule).not.toHaveBeenCalled();

      await reconcile_events(db() as never);
      await reconcile_events(db() as never);

      expect((await events_of(db(), npo.id)).map((e) => e.type)).toEqual([
        "payout.settled",
        "payout.returned",
      ]);
    });

    test("a grant the site was never told settled is not told returned", async () => {
      const npo = await seed_npo(500);
      await seed_payout(npo.id, "p-1", 100);
      await db()
        .insert(partner_tenants)
        .values({ npo_id: npo.id, event_secret: "not-used-here" });
      const transfer = await sent(npo, ["p-1"]);

      const res = await return_settlement(transfer);

      // the money still goes back to the nonprofit
      expect(res).toMatchObject({ status: "returned", credited: 100 });
      expect(await events_of(db(), npo.id)).toEqual([]);
    });

    test("a nonprofit with no partner site is told nothing and nothing is pushed", async () => {
      const npo = await seed_npo(500);
      await seed_payout(npo.id, "p-1", 100);
      const transfer = await sent(npo, ["p-1"]);

      const res = await return_settlement(transfer);

      expect(res).toMatchObject({ status: "returned", credited: 100 });
      expect(await events_of(db(), npo.id)).toEqual([]);
      expect(schedule).not.toHaveBeenCalled();
    });

    test("a partner site whose grant held no partner payment is told the return, and the settle it reverses listed none", async () => {
      const npo = await seed_npo(500);
      await seed_payout(npo.id, "p-1", 100);
      await db()
        .insert(partner_tenants)
        .values({ npo_id: npo.id, event_secret: "not-used-here" });
      const transfer = await sent(npo, ["p-1"]);
      await told_settled(npo.id, transfer);

      await return_settlement(transfer);

      expect(
        (await events_of(db(), npo.id)).map((e) => [
          e.type,
          e.data.payment_ids ?? null,
        ])
      ).toEqual([
        ["payout.settled", []],
        ["payout.returned", null],
      ]);
      expect(schedule).toHaveBeenCalledTimes(1);
    });

    test("a return that credits fewer payouts than the run held is told in proportion", async () => {
      const npo = await seed_npo(500);
      await seed_payout(npo.id, "p-1", 60);
      await seed_payout(npo.id, "p-2", 40);
      await db()
        .insert(partner_tenants)
        .values({ npo_id: npo.id, event_secret: "not-used-here" });
      const transfer = await sent(npo, ["p-1", "p-2"]);
      await told_settled(npo.id, transfer);
      await db()
        .update(payouts)
        .set({ type: "void" })
        .where(eq(payouts.id, "p-2"));

      await return_settlement(transfer);

      const events = (await events_of(db(), npo.id)).filter(
        (e) => e.type === "payout.returned"
      );
      expect(events).toHaveLength(1);
      // 60 of the run's 100 came back, of a $100.00 grant
      expect(events[0]!.data).toMatchObject({
        payout_id: transfer,
        amount: 6000,
        returned_at: RETURNED_AT,
      });
    });
  });

  test("a plain run's payouts go returned, the npo's cash is credited the run's gross, and ops is told once", async () => {
    const npo = await seed_npo(500);
    await seed_payout(npo.id, "p-1", 60);
    await seed_payout(npo.id, "p-2", 40);
    const transfer = await sent(npo, ["p-1", "p-2"]);
    expect(await npo_cash(npo.id)).toBe(400);

    const res = await return_settlement(transfer);

    expect(res).toMatchObject({ status: "returned", credited: 100 });
    expect(await payout_types()).toEqual({
      "p-1": "returned",
      "p-2": "returned",
    });
    expect(await npo_cash(npo.id)).toBe(500);
    expect(await status_of(transfer)).toBe("returned");
    expect(send_alert).toHaveBeenCalledOnce();
    const [alert] = send_alert.mock.calls[0]!;
    expect(alert.title).toBe(`Wise transfer returned for npo:${npo.id}`);
    expect(alert.fields).toEqual(
      expect.arrayContaining([
        { name: "npo", value: `${npo.id}: ${npo.name}` },
        { name: "settlement", value: transfer },
        { name: "amount", value: "100" },
        { name: "payout_ids", value: "p-1, p-2" },
      ])
    );
  });

  test("a run that withheld what the npo owed credits the gross, not the net it sent, and the npo owes it again", async () => {
    deductions.on = true;
    const npo = await seed_npo(500);
    await seed_payout(npo.id, "p-1", 500);
    await seed_owed(npo.id, "don-owed", 93.2);
    const transfer = await sent(npo, ["p-1"]);
    const [stlmt] = await db().select().from(settlements);
    expect(stlmt?.amount).toBe(406.8);
    expect(await npo_cash(npo.id)).toBe(0);
    const ref = stlmt!.other_id!;

    const res = await return_settlement(transfer);

    expect(res).toMatchObject({ status: "returned", credited: 500 });
    expect(await npo_cash(npo.id)).toBe(500);
    const [row] = await owed_for_donation("don-owed", db() as never);
    expect(row?.outstanding_usd).toBe(93.2);
    expect(await entries()).toEqual([
      { kind: "recover", reason: "grant_run", ref, usd: 93.2 },
      {
        kind: "repay",
        reason: "transfer_unfunded",
        ref: `unfunded:${ref}`,
        usd: 93.2,
      },
    ]);
  });

  test("a run that paid the npo a due-back credits the gross, and the due-back is owed to it again", async () => {
    deductions.on = true;
    const npo = await seed_npo(500);
    await seed_payout(npo.id, "p-1", 500);
    await seed_owed(npo.id, "don-owed", 93.2);
    // an earlier run recovered it all, then $50 of it was credited back
    await db().update(owed_amounts).set({
      recovered_usd: 93.2,
      recovered_at: "2026-09-20T00:00:00.000Z",
      credited_back_usd: 50,
      credited_back_at: "2026-09-25T00:00:00.000Z",
    });
    const transfer = await sent(npo, ["p-1"]);
    const [stlmt] = await db().select().from(settlements);
    expect(stlmt?.amount).toBe(550);

    const res = await return_settlement(transfer);

    expect(res).toMatchObject({ status: "returned", credited: 500 });
    expect(await npo_cash(npo.id)).toBe(500);
    const [row] = await owed_for_donation("don-owed", db() as never);
    expect(row?.outstanding_usd).toBe(-50);
  });

  test("a payout loss-refunded while its transfer was in flight is refunded as if pending once the money is back", async () => {
    const npo = await seed_npo(500);
    await seed_payout(npo.id, "p-1", 60);
    const { don } = await seed_donation_payout(npo.id, "p-2", 40);
    const transfer = await sent(npo, ["p-1", "p-2"], () => refund(don));
    expect(await payout_types()).toEqual({
      "p-1": "settled",
      "p-2": "refunded_loss",
    });
    expect(await npo_cash(npo.id)).toBe(400);

    const res = await return_settlement(transfer);

    expect(res).toMatchObject({
      status: "returned",
      credited: 100,
      returned: ["p-1"],
      loss_reversed: ["p-2"],
    });
    expect(await payout_types()).toEqual({
      "p-1": "returned",
      "p-2": "refunded",
    });
    // the run's 100 back, less the refunded gift's 40 its refund now takes
    expect(await npo_cash(npo.id)).toBe(460);
    const [row] = await owed_for_donation(don, db() as never);
    expect([row?.credited_back_usd, row?.outstanding_usd]).toEqual([40, 0]);
    const [d] = await db().select().from(dists);
    expect([d?.status, d?.refund_status]).toEqual(["refunded", "completed"]);
    const [dn] = await db()
      .select()
      .from(donations)
      .where(eq(donations.id, don));
    expect(dn?.status).toBe("refunded");
    expect(await db().select().from(loss_logs)).toEqual([]);
    expect(send_alert).toHaveBeenCalledOnce();
    expect(send_alert.mock.calls[0]![0].fields).toContainEqual({
      name: "loss_refund_reversed",
      value: "p-2",
    });
  });

  test("a run whose every payout was loss-refunded in flight still takes them back, and owns them once", async () => {
    const npo = await seed_npo(500);
    const { don } = await seed_donation_payout(npo.id, "p-1", 100);
    const transfer = await sent(npo, ["p-1"], () => refund(don));
    expect(await payout_types()).toEqual({ "p-1": "refunded_loss" });
    expect(await npo_cash(npo.id)).toBe(400);

    const res = await return_settlement(transfer);

    expect(res).toMatchObject({
      status: "returned",
      credited: 100,
      returned: [],
      loss_reversed: ["p-1"],
    });
    expect(await payout_types()).toEqual({ "p-1": "refunded" });
    // the run's 100 back, less the refunded gift's 100 its refund now takes
    expect(await npo_cash(npo.id)).toBe(400);
    const [row] = await owed_for_donation(don, db() as never);
    expect([row?.credited_back_usd, row?.outstanding_usd]).toEqual([100, 0]);
    expect(await status_of(transfer)).toBe("returned");
  });

  test("a hand-sent copy of an all-loss run, returned after it, credits nothing again", async () => {
    const npo = await seed_npo(500);
    const { don } = await seed_donation_payout(npo.id, "p-1", 100);
    const run = await sent(npo, ["p-1"], () => refund(don));
    const [first] = await db().select().from(settlements);
    await db()
      .insert(settlements)
      .values({ ...first!, id: "hand-sent-1", other_id: "hand-ref" });

    await return_settlement(run);
    const res = await return_settlement("hand-sent-1");

    expect(res).toEqual({ status: "nothing_to_return" });
    expect(await npo_cash(npo.id)).toBe(400);
  });

  test("a hand-sent copy of an all-loss run, returned before it, takes nothing: only the run's own return credits", async () => {
    const npo = await seed_npo(500);
    const { don } = await seed_donation_payout(npo.id, "p-1", 100);
    const run = await sent(npo, ["p-1"], () => refund(don));
    const [first] = await db().select().from(settlements);
    await db()
      .insert(settlements)
      .values({ ...first!, id: "hand-sent-1", other_id: "hand-ref" });

    expect(await return_settlement("hand-sent-1")).toEqual({
      status: "nothing_to_return",
    });
    expect(await payout_types()).toEqual({ "p-1": "refunded_loss" });
    expect(await npo_cash(npo.id)).toBe(400);

    const res = await return_settlement(run);

    expect(res).toMatchObject({ status: "returned", loss_reversed: ["p-1"] });
    expect(await payout_types()).toEqual({ "p-1": "refunded" });
    expect(await npo_cash(npo.id)).toBe(400);
  });

  describe("a run recorded before the settle stamped loss-refunded payouts", () => {
    const unstamp = (id: string) =>
      db().update(payouts).set({ settled_id: null }).where(eq(payouts.id, id));

    test("a mixed run takes back its unowned loss payout as its own", async () => {
      const npo = await seed_npo(500);
      await seed_payout(npo.id, "p-1", 60);
      const { don } = await seed_donation_payout(npo.id, "p-2", 40);
      const transfer = await sent(npo, ["p-1", "p-2"], () => refund(don));
      await unstamp("p-2");

      const res = await return_settlement(transfer);

      expect(res).toMatchObject({
        status: "returned",
        credited: 100,
        returned: ["p-1"],
        loss_reversed: ["p-2"],
      });
      expect(await payout_types()).toEqual({
        "p-1": "returned",
        "p-2": "refunded",
      });
      expect(await npo_cash(npo.id)).toBe(460);
      const [owner] = await db()
        .select({ s: payouts.settled_id })
        .from(payouts)
        .where(eq(payouts.id, "p-2"));
      expect(owner?.s).toBe(transfer);
    });

    test("an all-refunded run is taken back, not marked returned empty", async () => {
      const npo = await seed_npo(500);
      const { don } = await seed_donation_payout(npo.id, "p-1", 100);
      const transfer = await sent(npo, ["p-1"], () => refund(don));
      await unstamp("p-1");

      const res = await return_settlement(transfer);

      expect(res).toMatchObject({ status: "returned", loss_reversed: ["p-1"] });
      expect(await payout_types()).toEqual({ "p-1": "refunded" });
      expect(await npo_cash(npo.id)).toBe(400);
      expect(await status_of(transfer)).toBe("returned");
    });

    test("a copy listing the same sources makes it unclear: nothing credited, not final, told once", async () => {
      const npo = await seed_npo(500);
      const { don } = await seed_donation_payout(npo.id, "p-1", 100);
      const run = await sent(npo, ["p-1"], () => refund(don));
      await unstamp("p-1");
      const [first] = await db().select().from(settlements);
      await db()
        .insert(settlements)
        .values({ ...first!, id: "hand-sent-1", other_id: "hand-ref" });

      expect(await return_settlement(run)).toEqual({
        status: "ownership_unclear",
        first: true,
      });
      expect(await return_settlement(run)).toEqual({
        status: "ownership_unclear",
        first: false,
      });

      expect(await payout_types()).toEqual({ "p-1": "refunded_loss" });
      expect(await npo_cash(npo.id)).toBe(400);
      expect(await status_of(run)).toBe("awaiting_repair");
      expect(send_alert).toHaveBeenCalledOnce();
    });

    test("amounts that don't add up stamp nothing and credit nothing", async () => {
      const npo = await seed_npo(500);
      await seed_payout(npo.id, "p-1", 60);
      const { don } = await seed_donation_payout(npo.id, "p-2", 40);
      const transfer = await sent(npo, ["p-1", "p-2"], () => refund(don));
      await unstamp("p-2");
      await db()
        .update(settlements)
        .set({ amount: 90 })
        .where(eq(settlements.id, transfer));

      expect(await return_settlement(transfer)).toMatchObject({
        status: "gross_mismatch",
      });
      expect(await npo_cash(npo.id)).toBe(400);
      const [owner] = await db()
        .select({ s: payouts.settled_id })
        .from(payouts)
        .where(eq(payouts.id, "p-2"));
      expect(owner?.s).toBeNull();
      expect(await status_of(transfer)).toBe("");
    });
  });

  test("a payout loss-refunded after it settled is refunded as if pending once the money is back", async () => {
    const npo = await seed_npo(500);
    await seed_payout(npo.id, "p-1", 60);
    const { don } = await seed_donation_payout(npo.id, "p-2", 40);
    const transfer = await sent(npo, ["p-1", "p-2"]);
    await refund(don);
    expect(await payout_types()).toEqual({
      "p-1": "settled",
      "p-2": "refunded_loss",
    });
    const [settled_loss] = await db()
      .select({ settled_id: payouts.settled_id })
      .from(payouts)
      .where(eq(payouts.id, "p-2"));
    expect(settled_loss?.settled_id).toBe(transfer);
    expect(await npo_cash(npo.id)).toBe(400);

    const res = await return_settlement(transfer);

    expect(res).toMatchObject({
      status: "returned",
      credited: 100,
      loss_reversed: ["p-2"],
    });
    expect(await payout_types()).toEqual({
      "p-1": "returned",
      "p-2": "refunded",
    });
    expect(await npo_cash(npo.id)).toBe(460);
    const [row] = await owed_for_donation(don, db() as never);
    expect(row?.outstanding_usd).toBe(0);
    const [d] = await db().select().from(dists);
    expect(d?.refund_status).toBe("completed");
  });

  test("a loss refund from before the owed ledger is kept, credited, and named to ops without stopping the return", async () => {
    const npo = await seed_npo(500);
    await seed_payout(npo.id, "p-1", 60);
    const { don } = await seed_donation_payout(npo.id, "p-2", 40);
    const transfer = await sent(npo, ["p-1", "p-2"], async () => {
      await refund(don);
      // a refund recorded before the ledger wrote a loss log and no owed row
      await db().delete(owed_amounts);
    });

    const res = await return_settlement(transfer);

    expect(res).toMatchObject({ status: "returned", credited: 100 });
    expect(await payout_types()).toEqual({
      "p-1": "returned",
      "p-2": "refunded_loss",
    });
    expect(await npo_cash(npo.id)).toBe(500);
    expect(await status_of(transfer)).toBe("returned");
    expect(send_alert).toHaveBeenCalledTimes(2);
    const [kept] = send_alert.mock.calls[1]!;
    expect(kept.body).toMatch(/debit the cash or reverse the loss log/);
    expect(kept.fields).toContainEqual({
      name: "not_reversed",
      value: expect.stringMatching(/^p-2: .*has no amount owed/),
    });
  });

  test("a second detection of the same return changes nothing and tells no one", async () => {
    deductions.on = true;
    const npo = await seed_npo(500);
    await seed_payout(npo.id, "p-1", 500);
    await seed_owed(npo.id, "don-owed", 93.2);
    const transfer = await sent(npo, ["p-1"]);
    await return_settlement(transfer);
    const before = {
      cash: await npo_cash(npo.id),
      types: await payout_types(),
      entries: await entries(),
    };
    send_alert.mockReset();

    const res = await return_settlement(transfer);

    expect(res).toEqual({ status: "already_returned" });
    expect({
      cash: await npo_cash(npo.id),
      types: await payout_types(),
      entries: await entries(),
    }).toEqual(before);
    expect(send_alert).not.toHaveBeenCalled();
  });

  test("a settled payout of the run that already moved on another way is neither moved nor credited, and is named", async () => {
    const npo = await seed_npo(500);
    await seed_payout(npo.id, "p-1", 60);
    await seed_payout(npo.id, "p-2", 40);
    const transfer = await sent(npo, ["p-1", "p-2"]);
    await db()
      .update(payouts)
      .set({ type: "void" })
      .where(eq(payouts.id, "p-2"));

    const res = await return_settlement(transfer);

    expect(res).toMatchObject({
      status: "returned",
      credited: 60,
      returned: ["p-1"],
      moved_on: ["p-2"],
    });
    expect(await payout_types()).toEqual({ "p-1": "returned", "p-2": "void" });
    expect(await npo_cash(npo.id)).toBe(460);
    expect(send_alert.mock.calls[0]![0].fields).toContainEqual({
      name: "moved_on_not_credited",
      value: "p-2",
    });
  });

  test("a run with no payout left to take back is marked returned, credits nothing, and asks for a check by hand", async () => {
    const npo = await seed_npo(500);
    await seed_payout(npo.id, "p-1", 100);
    const transfer = await sent(npo, ["p-1"]);
    await db()
      .update(payouts)
      .set({ type: "pending" })
      .where(eq(payouts.id, "p-1"));

    const res = await return_settlement(transfer);

    expect(res).toEqual({ status: "nothing_to_return" });
    expect(await npo_cash(npo.id)).toBe(400);
    expect(await status_of(transfer)).toBe("returned");
    const [alert] = send_alert.mock.calls[0]!;
    expect(alert.title).toBe(
      `Wise transfer returned, nothing to return: npo:${npo.id}`
    );
    expect(alert.body).toMatch(/check by hand/);
  });

  test.each([
    ["the run first", ["run", "hand"]],
    ["the hand-sent copy first", ["hand", "run"]],
  ] as const)(
    "a run sent twice, the second by hand, both returned (%s): the npo is credited once",
    async (_, order) => {
      const npo = await seed_npo(500);
      await seed_payout(npo.id, "p-1", 100);
      const run = await sent(npo, ["p-1"]);
      const [first] = await db().select().from(settlements);
      // the hand-made row: its own transfer, the same sources
      await db()
        .insert(settlements)
        .values({
          ...first!,
          id: "hand-sent-1",
          other_id: "hand-ref",
          date: "2026-10-01T00:00:00.000Z",
        });
      const id = { run, hand: "hand-sent-1" };

      const statuses: Record<string, string> = {};
      for (const which of order) {
        statuses[which] = (await return_settlement(id[which])).status;
      }

      expect(await npo_cash(npo.id)).toBe(500);
      expect(await payout_types()).toEqual({ "p-1": "returned" });
      expect(await status_of(run)).toBe("returned");
      expect(await status_of("hand-sent-1")).toBe("returned");
      expect(statuses).toEqual({ run: "returned", hand: "nothing_to_return" });
    }
  );

  test("a hand-sent copy of a run with a payout loss-refunded in flight owns none of it: only the run reverses the loss", async () => {
    const npo = await seed_npo(500);
    await seed_payout(npo.id, "p-1", 60);
    const { don } = await seed_donation_payout(npo.id, "p-2", 40);
    const run = await sent(npo, ["p-1", "p-2"], () => refund(don));
    const [first] = await db().select().from(settlements);
    await db()
      .insert(settlements)
      .values({ ...first!, id: "hand-sent-1", other_id: "hand-ref" });

    expect(await return_settlement("hand-sent-1")).toEqual({
      status: "nothing_to_return",
    });
    expect(await payout_types()).toEqual({
      "p-1": "settled",
      "p-2": "refunded_loss",
    });
    expect(await npo_cash(npo.id)).toBe(400);

    await return_settlement(run);

    expect(await payout_types()).toEqual({
      "p-1": "returned",
      "p-2": "refunded",
    });
    expect(await npo_cash(npo.id)).toBe(460);
  });

  test("a run whose payouts don't add up to what the ledger says it sent changes nothing and tells ops both figures", async () => {
    const npo = await seed_npo(500);
    await seed_payout(npo.id, "p-1", 100);
    const transfer = await sent(npo, ["p-1"]);
    await db()
      .update(settlements)
      .set({ amount: 90 })
      .where(eq(settlements.id, transfer));

    const res = await return_settlement(transfer);

    expect(res).toEqual({
      status: "gross_mismatch",
      recomputed: 100,
      ledger: 90,
    });
    expect(await npo_cash(npo.id)).toBe(400);
    expect(await payout_types()).toEqual({ "p-1": "settled" });
    expect(await status_of(transfer)).toBe("");
    const [alert] = send_alert.mock.calls[0]!;
    expect(alert.fields).toEqual(
      expect.arrayContaining([
        { name: "recomputed", value: "100" },
        { name: "ledger", value: "90" },
      ])
    );
  });
});

describe("poll_wise_returns", () => {
  const NOW = "2026-11-12T12:00:00.000Z";
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(NOW) });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function seed_settlement(
    npo_id: number,
    id: string,
    o: Partial<typeof settlements.$inferInsert> = {}
  ) {
    await db()
      .insert(settlements)
      .values({
        id,
        other_id: `ref-${id}`,
        npo_id,
        date: "2026-11-01T00:00:00.000Z",
        amount: 100,
        sources: [],
        status: "",
        ...o,
      });
  }

  describe("a re-send that did not land after a return", () => {
    const stuck = async (npo_id: number, bank_updated: string) => {
      await seed_settlement(npo_id, "2001", {
        status: "returned",
        recipient_id: "old-bank",
      });
      await seed_payout(npo_id, "p-back", 100);
      await db()
        .update(payouts)
        .set({ type: "returned", settled_id: "2001" })
        .where(eq(payouts.id, "p-back"));
      await db().insert(banking_apps).values({
        id: RECIPIENT,
        npo_id,
        status: "default",
        date_created: bank_updated,
        updated_at: bank_updated,
      });
    };

    test("the next poll moves the returned payouts back to pending once a newer default account holds", async () => {
      const npo = await seed_npo(0);
      await stuck(npo.id, "2026-11-10T00:00:00.000Z");

      await poll_wise_returns(async () => "outgoing_payment_sent");

      expect(await payout_types()).toEqual({ "p-back": "pending" });
    });

    test("moves nothing while the npo is still held", async () => {
      const npo = await seed_npo(0);
      await stuck(npo.id, "2026-10-01T00:00:00.000Z");

      await poll_wise_returns(async () => "outgoing_payment_sent");

      expect(await payout_types()).toEqual({ "p-back": "returned" });
    });
  });

  test("asks wise of every open real transfer whatever its age, and of a delivered one only for 90 days", async () => {
    const npo = await seed_npo(0);
    await seed_settlement(npo.id, "1001");
    await seed_settlement(npo.id, "1002", { status: "outgoing_payment_sent" });
    await seed_settlement(npo.id, "1003", {
      status: "returned",
      recipient_id: "555",
    });
    await seed_settlement(npo.id, "1004", { status: "charged_back" });
    // a manual cancel past the window with no payout waiting on wise: history, never polled
    await seed_settlement(npo.id, "1005", {
      status: "cancelled",
      date: "2026-01-13T00:00:00.000Z",
    });
    // cancelled inside the window: a refund may follow, so it is read
    await seed_settlement(npo.id, "1013", { status: "cancelled" });
    // never read, and old: open, so polled
    await seed_settlement(npo.id, "1006", { date: "2026-01-13T00:00:00.000Z" });
    await seed_settlement(npo.id, "1007", { date: "2026-08-14T12:00:00.000Z" });
    // one per guard on a row with no transfer behind it: no ref, nothing sent
    await seed_settlement(npo.id, "1008", { other_id: null });
    await seed_settlement(npo.id, "1009", { amount: 0 });
    // delivered: polled for 90 days only, and the state written before wise's own were kept
    await seed_settlement(npo.id, "1010", {
      status: "outgoing_payment_sent",
      date: "2026-05-01T00:00:00.000Z",
    });
    await seed_settlement(npo.id, "1011", {
      status: "settled",
      date: "2026-03-01T00:00:00.000Z",
    });
    // funded then cancelled by wise, its payout bounced: on the way to a refund
    await seed_settlement(npo.id, "1012", {
      status: "cancelled",
      date: "2026-05-01T00:00:00.000Z",
    });
    await seed_payout(npo.id, "payout-1012", 100);
    await db()
      .update(payouts)
      .set({ type: "bounced", settled_id: "1012" })
      .where(eq(payouts.id, "payout-1012"));
    const lookup = vi.fn(async (_: number) => "outgoing_payment_sent");

    await poll_wise_returns(lookup);

    expect(lookup.mock.calls.map(([id]) => id).sort()).toEqual([
      1001, 1002, 1006, 1007, 1012, 1013,
    ]);
  });

  test("stores the recipient wise names on a transfer, and reads it for a returned run recorded without one", async () => {
    const npo = await seed_npo(0);
    await seed_settlement(npo.id, "3001");
    await seed_settlement(npo.id, "3002", { status: "returned" });
    const recipients = async () =>
      Object.fromEntries(
        (await db().select().from(settlements)).map((s) => [
          s.id,
          s.recipient_id,
        ])
      );

    await poll_wise_returns(async (id) => ({
      status: id === 3001 ? "processing" : "funds_refunded",
      recipient: `bank-${id}`,
    }));

    expect(await recipients()).toEqual({
      "3001": "bank-3001",
      "3002": "bank-3002",
    });
  });

  test.each([["returned"], ["awaiting_repair"]])(
    "a %s run older than the poll window still has its recipient read off the transfer, so its npo's hold can lift",
    async (status) => {
      const npo = await seed_npo(0);
      await seed_settlement(npo.id, "3101", {
        status,
        date: "2025-01-01T00:00:00.000Z",
      });
      await seed_settlement(npo.id, "3102", {
        status: "returned",
        recipient_id: "kept",
        date: "2025-01-02T00:00:00.000Z",
      });
      const lookup = vi.fn(async (id: number) => ({
        status: "funds_refunded",
        recipient: `bank-${id}`,
      }));

      await poll_wise_returns(lookup);

      const rows = Object.fromEntries(
        (await db().select().from(settlements)).map((s) => [
          s.id,
          s.recipient_id,
        ])
      );
      expect(rows).toEqual({ "3101": "bank-3101", "3102": "kept" });
      expect(lookup.mock.calls.map(([id]) => id)).toEqual([3101]);
    }
  );

  test("a transfer seen cancelled is polled on, and its money coming back takes the run back", async () => {
    const npo = await seed_npo(500);
    await seed_payout(npo.id, "p-1", 100);
    const transfer = await sent(npo, ["p-1"]);

    await poll_wise_returns(async () => "cancelled");
    expect(await status_of(transfer)).toBe("cancelled");
    await poll_wise_returns(async () => "funds_refunded");

    expect(await status_of(transfer)).toBe("returned");
    expect(await payout_types()).toEqual({ "p-1": "returned" });
    expect(await npo_cash(npo.id)).toBe(500);
    expect(send_alert.mock.calls.map(([a]) => a.title)).toEqual([
      `Wise transfer cancelled: npo:${npo.id}`,
      `Wise transfer returned for npo:${npo.id}`,
    ]);
  });

  test("a return that fails changes nothing, gives ops the steps by hand, and is tried again by the next poll", async () => {
    const npo = await seed_npo(500);
    await seed_payout(npo.id, "p-1", 100);
    const transfer = await sent(npo, ["p-1"]);
    const real = db().transaction.bind(db());
    vi.spyOn(db(), "transaction").mockImplementationOnce((run) =>
      real(async (tx) => {
        await run(tx);
        throw new Error("connection lost");
      })
    );

    await poll_wise_returns(async () => "funds_refunded");

    expect(await payout_types()).toEqual({ "p-1": "settled" });
    expect(await npo_cash(npo.id)).toBe(400);
    expect(send_alert).toHaveBeenCalledOnce();
    const [alert] = send_alert.mock.calls[0]!;
    expect(alert.title).toBe(
      `Wise transfer returned, not recorded: settlement ${transfer}`
    );
    // the hold keys on the settlement: left out, the account that bounced is paid again
    expect(alert.body).toMatch(/set the settlement to returned/);
    // every payout set to returned would take the refunded one along, and re-send it
    expect(alert.body).toMatch(
      /set the settled, processing and bounced payouts.*to returned/
    );
    // a gift refunded to its donor is not paid out again
    expect(alert.body).toMatch(
      /already refunded to its donor.*run reverse_unfunded_payout_loss/
    );

    await poll_wise_returns(async () => "funds_refunded");

    expect(await status_of(transfer)).toBe("returned");
    expect(await payout_types()).toEqual({ "p-1": "returned" });
    expect(await npo_cash(npo.id)).toBe(500);
  });

  test("a returned transfer of an npo since moved to manual wire puts its payouts back on the Manual wires page, and says so", async () => {
    const npo = await seed_npo(500);
    await seed_payout(npo.id, "p-1", 100);
    await sent(npo, ["p-1"]);
    await db()
      .update(npos)
      .set({ payout_method: "manual_wire" })
      .where(eq(npos.id, npo.id));

    await poll_wise_returns(async () => "funds_refunded");

    expect(await payout_types()).toEqual({ "p-1": "pending" });
    const sent_alerts = send_alert.mock.calls.map(([a]) => a);
    expect(sent_alerts.map((a) => a.title)).toEqual([
      `Wise transfer returned for npo:${npo.id}`,
      `Returned payouts pending again for npo:${npo.id}`,
    ]);
    for (const a of sent_alerts) {
      expect(a.body).toMatch(/back on the Manual wires page to wire/);
      expect(a.body).not.toMatch(/grants run|bank account/);
    }
  });

  /** the npo's account the grants run pays, approved or made default at `at` */
  const seed_default_bank = (npo_id: number, at: string) =>
    db().insert(banking_apps).values({
      id: "bank-1",
      npo_id,
      status: "default",
      date_created: at,
      updated_at: at,
    });

  test("a return found after the npo's account changed re-sends its payouts, and tells ops", async () => {
    const npo = await seed_npo(500);
    await seed_payout(npo.id, "p-1", 100);
    const transfer = await sent(npo, ["p-1"]);
    await seed_default_bank(npo.id, "2026-11-12T13:00:00.000Z");

    await poll_wise_returns(async () => "funds_refunded");

    expect(await status_of(transfer)).toBe("returned");
    expect(await payout_types()).toEqual({ "p-1": "pending" });
    expect(await npo_cash(npo.id)).toBe(500);
    const notice = send_alert.mock.calls
      .map(([a]) => a)
      .find(
        (a) => a.title === `Returned payouts pending again for npo:${npo.id}`
      );
    expect(notice).toMatchObject({
      type: "NOTICE",
      fields: [{ name: "payout_ids", value: "p-1" }],
    });
  });

  test("a return found while the npo still pays the account it was sent to keeps its payouts returned", async () => {
    const npo = await seed_npo(500);
    await seed_payout(npo.id, "p-1", 100);
    await seed_default_bank(npo.id, "2026-11-01T00:00:00.000Z");
    await sent(npo, ["p-1"]);

    await poll_wise_returns(async () => "funds_refunded");

    expect(await payout_types()).toEqual({ "p-1": "returned" });
    expect(send_alert).toHaveBeenCalledOnce();
  });

  test("stores each observed state that changed, and tells no one of an ordinary one", async () => {
    const npo = await seed_npo(0);
    await seed_settlement(npo.id, "1001");
    await seed_settlement(npo.id, "1002", { status: "processing" });

    await poll_wise_returns(async () => "outgoing_payment_sent");

    expect(await status_of("1001")).toBe("outgoing_payment_sent");
    expect(await status_of("1002")).toBe("outgoing_payment_sent");
    expect(send_alert).not.toHaveBeenCalled();
  });

  test.each([
    "charged_back",
    "cancelled",
    "unknown",
    "bounced_back",
    "some_new_state",
  ])(
    "a transfer now %s is stored and alerted once, bounces its payouts and holds the npo",
    async (state) => {
      const npo = await seed_npo(0);
      await seed_payout(npo.id, "p-1", 100);
      await seed_settlement(npo.id, "1001", {
        status: "outgoing_payment_sent",
      });
      await db()
        .update(payouts)
        .set({ type: "settled", settled_id: "1001", settled_date: NOW })
        .where(eq(payouts.id, "p-1"));

      await poll_wise_returns(async () => state);
      await poll_wise_returns(async () => state);

      expect(await status_of("1001")).toBe(state);
      expect(await payout_types()).toEqual({ "p-1": "bounced" });
      expect(await npo_cash(npo.id)).toBe(0);
      expect(send_alert).toHaveBeenCalledOnce();
      const [alert] = send_alert.mock.calls[0]!;
      expect(alert.title).toBe(`Wise transfer ${state}: npo:${npo.id}`);
      expect(alert.body).toMatch(
        state === "cancelled" || state === "bounced_back"
          ? /the next poll takes the run back by itself; if Wise delivers it late.*Change nothing by hand/
          : state === "charged_back"
            ? /was charged back: nothing was credited or re-sent.*resolve it by hand/
            : /check the transfer in Wise.*if Wise refunds it, the next poll takes the run back/
      );
      expect(alert.fields).toEqual(
        expect.arrayContaining([
          { name: "settlement", value: "1001" },
          { name: "state", value: state },
          { name: "was", value: "outgoing_payment_sent" },
        ])
      );
    }
  );

  test("a transfer whose money came back is taken back once, however many polls see it", async () => {
    const npo = await seed_npo(500);
    await seed_payout(npo.id, "p-1", 100);
    const transfer = await sent(npo, ["p-1"]);

    await poll_wise_returns(async () => "funds_refunded");
    await poll_wise_returns(async () => "funds_refunded");

    expect(await status_of(transfer)).toBe("returned");
    expect(await payout_types()).toEqual({ "p-1": "returned" });
    expect(await npo_cash(npo.id)).toBe(500);
    expect(send_alert).toHaveBeenCalledOnce();
  });

  test("a lookup that fails is reported and the rest are still polled", async () => {
    const npo = await seed_npo(0);
    await seed_settlement(npo.id, "1001");
    await seed_settlement(npo.id, "1002");
    const lookup = vi.fn(async (id: number) => {
      if (id === 1001) throw "wise 503";
      return "processing";
    });

    await poll_wise_returns(lookup);

    expect(await status_of("1001")).toBe("");
    expect(await status_of("1002")).toBe("processing");
    expect(report_error).toHaveBeenCalledWith("wise 503", {
      settlement_id: "1001",
    });
  });

  describe("the daily Wise returns check", () => {
    const poll = async () => {
      const { run_tick } = await import("../../workers/cron-tick");
      await run_tick({ job: "wise-returns", at: Date.UTC(2025, 0, 1, 2, 30) });
    };

    beforeEach(() => {
      transfer_get.mockClear();
    });

    test("the Cloudflare job reads each transfer's state from Wise", async () => {
      const npo = await seed_npo(0);
      await seed_settlement(npo.id, "2449407370");

      await poll();

      expect(transfer_get).toHaveBeenCalledOnce();
      expect(transfer_get).toHaveBeenCalledWith(2449407370);
      expect(await status_of("2449407370")).toBe("returned");
    });

    test("a transfer reported sent stores what wise sent and its fee", async () => {
      const npo = await seed_npo(0);
      await seed_settlement(npo.id, "1001");
      const [{ amount }] = await db()
        .select({ amount: settlements.amount })
        .from(settlements)
        .where(eq(settlements.id, "1001"));
      transfer_get.mockResolvedValueOnce({
        id: 1001,
        status: "outgoing_payment_sent",
        targetAccount: 555,
        sourceValue: amount - 1.13,
        sourceCurrency: "USD",
        targetValue: 91.42,
        targetCurrency: "EUR",
      });

      await poll();

      const [row] = await db()
        .select()
        .from(settlements)
        .where(eq(settlements.id, "1001"));
      expect(row).toMatchObject({
        status: "outgoing_payment_sent",
        arrived_minor: 9142,
        arrived_currency: "EUR",
        fee_minor: 113,
      });
    });

    test("a transfer wise answers without a state is not taken for a change", async () => {
      const npo = await seed_npo(0);
      await seed_settlement(npo.id, "1001");
      transfer_get.mockResolvedValueOnce({ id: 1001 });

      await poll();

      expect(transfer_get).toHaveBeenCalledWith(1001);
      expect(await status_of("1001")).toBe("");
      expect(report_error).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.stringMatching(/no status/),
        }),
        { settlement_id: "1001" }
      );
    });
  });
});
