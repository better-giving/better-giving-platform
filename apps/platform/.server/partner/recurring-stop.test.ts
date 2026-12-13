import { PayPalApiError } from "@better-giving/paypal";
import { eq, sql } from "drizzle-orm";
import Stripe from "stripe";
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
import { seed_partner_recurring } from "#/__tests__/fixtures/partner";
import type { DbOrTx } from "../pg/queries/helpers";
import type { TestDb } from "../pg/test-utils/pglite";

const report_error = vi.hoisted(() => vi.fn());
const send_alert = vi.hoisted(() => vi.fn(async (_alert: unknown) => {}));
const stripe = vi.hoisted(() => ({
  subscriptions: {
    retrieve: vi.fn(),
    cancel: vi.fn(),
    list: vi.fn(),
  },
  setupIntents: { cancel: vi.fn(), retrieve: vi.fn() },
}));
const paypal = vi.hoisted(() => ({
  cancel_subscription: vi.fn(),
  get_subscription: vi.fn(),
}));

vi.mock("#/errors/report", () => ({ report_error }));
vi.mock("../kit/slack", () => ({ fiat_monitor: { send_alert } }));
vi.mock("../kit/stripe", () => ({ stripe }));
vi.mock("../kit/paypal", () => ({ paypal }));

const { create_test_db } = await import("../pg/test-utils/pglite");
const { donations } = await import("../pg/schema/donation");
const { npos } = await import("../pg/schema/npo");
const { partner_recurring, partner_payments, partner_tenants, partner_keys } =
  await import("../pg/schema/partner");
const { hold_stop, try_stop, retry_stops, STOP_ALERT_AFTER, STOP_BUDGET_MS } =
  await import("./recurring-stop");

let t: TestDb;
const db = () => t.db;
/** the same db, as the module under test is typed to take it */
const pg = () => t.db as unknown as DbOrTx;

beforeAll(async () => {
  t = await create_test_db();
}, 30_000);
afterAll(async () => {
  await t.client.close();
});

beforeEach(async () => {
  vi.clearAllMocks();
  stripe.subscriptions.retrieve.mockResolvedValue({ status: "active" });
  stripe.subscriptions.cancel.mockResolvedValue({ status: "canceled" });
  stripe.subscriptions.list.mockResolvedValue({ data: [] });
  stripe.setupIntents.cancel.mockResolvedValue({ status: "canceled" });
  paypal.cancel_subscription.mockResolvedValue(undefined);
  await db().delete(partner_recurring);
  await db().delete(partner_payments);
  await db().delete(donations);
  await db().delete(partner_keys);
  await db().delete(partner_tenants);
  await db().delete(npos);
});

const seed = async () => {
  const npo = (await seed_npo(db(), { registration_number: "EIN-1" }))!;
  return seed_partner_recurring(db(), { npo_id: npo.id, donation_id: "don-1" });
};

const row = async (id: string) =>
  (
    await db()
      .select()
      .from(partner_recurring)
      .where(eq(partner_recurring.id, id))
  )[0]!;

/** brings every held stop due, as time passing would */
const make_due = () =>
  db()
    .update(partner_recurring)
    .set({ stop_next_at: sql`now() - interval '1 second'` });

const stripe_error = (code: string, statusCode = 400) =>
  new Stripe.errors.StripeInvalidRequestError({
    type: "invalid_request_error",
    code,
    statusCode,
    message: code,
  });

describe("a held stop", () => {
  test("a stripe subscription whose cancel fails is retried by the sweep until stripe confirms", async () => {
    const id = await seed();
    await hold_stop(pg(), id, { kind: "stripe_subscription", id: "sub_1" });
    stripe.subscriptions.cancel.mockRejectedValueOnce(
      new Error("socket hang up")
    );

    expect(await try_stop(pg(), id)).toBe(false);
    const failed = await row(id);
    expect(failed).toMatchObject({
      stop_attempts: 1,
      stop_last_error: "socket hang up",
      stop_confirmed_at: null,
    });
    expect(failed.stop_next_at).not.toBeNull();
    // not due yet: the sweep leaves it
    expect(await retry_stops(pg())).toBe(0);

    await make_due();
    expect(await retry_stops(pg())).toBe(1);

    expect(stripe.subscriptions.cancel).toHaveBeenCalledTimes(2);
    expect(stripe.subscriptions.cancel).toHaveBeenLastCalledWith(
      "sub_1",
      expect.anything()
    );
    const done = await row(id);
    expect(done.stop_confirmed_at).not.toBeNull();
    expect(done.stop_next_at).toBeNull();
    await make_due();
    expect(await retry_stops(pg())).toBe(0);
  });

  test.each([
    [
      "a stripe subscription already canceled",
      { kind: "stripe_subscription", id: "sub_1" } as const,
      () =>
        stripe.subscriptions.retrieve.mockResolvedValue({ status: "canceled" }),
    ],
    [
      "a setup intent already canceled",
      { kind: "stripe_setup_intent", id: "seti_1" } as const,
      () => {
        stripe.setupIntents.cancel.mockRejectedValue(
          stripe_error("setup_intent_unexpected_state")
        );
        stripe.setupIntents.retrieve.mockResolvedValue({ status: "canceled" });
      },
    ],
    [
      "a paypal subscription already cancelled",
      { kind: "paypal_subscription", id: "I-SUB1" } as const,
      () => {
        paypal.cancel_subscription.mockRejectedValue(
          new PayPalApiError("cancel subscription", 422, "{}")
        );
        paypal.get_subscription.mockResolvedValue({ status: "CANCELLED" });
      },
    ],
  ])("%s counts as stopped", async (_, stop, arrange) => {
    const id = await seed();
    arrange();
    await hold_stop(pg(), id, stop);

    expect(await try_stop(pg(), id)).toBe(true);

    expect(stripe.subscriptions.cancel).not.toHaveBeenCalled();
    expect((await row(id)).stop_confirmed_at).not.toBeNull();
  });

  test("a setup intent that succeeded meanwhile has the order's subscription, recorded or not, cancelled", async () => {
    const id = await seed();
    stripe.setupIntents.cancel.mockRejectedValue(
      stripe_error("setup_intent_unexpected_state")
    );
    stripe.setupIntents.retrieve.mockResolvedValue({
      status: "succeeded",
      customer: "cus_1",
    });
    stripe.subscriptions.list.mockResolvedValue({
      data: [
        { id: "sub_other", status: "active", metadata: { order_id: "x" } },
        { id: "sub_old", status: "canceled", metadata: { order_id: "don-1" } },
        { id: "sub_new", status: "active", metadata: { order_id: "don-1" } },
      ],
    });
    await hold_stop(pg(), id, { kind: "stripe_setup_intent", id: "seti_1" });

    expect(await try_stop(pg(), id)).toBe(true);

    expect(stripe.subscriptions.list).toHaveBeenCalledWith(
      expect.objectContaining({ customer: "cus_1", status: "all" })
    );
    expect(stripe.subscriptions.cancel).toHaveBeenCalledOnce();
    expect(stripe.subscriptions.cancel).toHaveBeenCalledWith(
      "sub_new",
      expect.anything()
    );
  });

  test("a setup intent's customer with more than one page of subscriptions has the order's cancelled from a later page", async () => {
    const id = await seed();
    stripe.setupIntents.cancel.mockRejectedValue(
      stripe_error("setup_intent_unexpected_state")
    );
    stripe.setupIntents.retrieve.mockResolvedValue({
      status: "succeeded",
      customer: "cus_1",
    });
    stripe.subscriptions.list
      .mockResolvedValueOnce({
        data: [
          { id: "sub_a", status: "active", metadata: { order_id: "x" } },
          { id: "sub_b", status: "active", metadata: { order_id: "y" } },
        ],
        has_more: true,
      })
      .mockResolvedValueOnce({
        data: [
          { id: "sub_new", status: "active", metadata: { order_id: "don-1" } },
        ],
        has_more: false,
      });
    await hold_stop(pg(), id, { kind: "stripe_setup_intent", id: "seti_1" });

    expect(await try_stop(pg(), id)).toBe(true);

    expect(stripe.subscriptions.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ customer: "cus_1", starting_after: "sub_b" })
    );
    expect(stripe.subscriptions.cancel).toHaveBeenCalledExactlyOnceWith(
      "sub_new",
      expect.anything()
    );
  });

  test("a paypal subscription still awaiting approval waits, uncounted, and is stopped once approved", async () => {
    const id = await seed();
    paypal.cancel_subscription.mockRejectedValueOnce(
      new PayPalApiError("cancel subscription", 422, "{}")
    );
    paypal.get_subscription.mockResolvedValueOnce({
      status: "APPROVAL_PENDING",
    });
    await hold_stop(pg(), id, { kind: "paypal_subscription", id: "I-SUB1" });

    expect(await try_stop(pg(), id)).toBe(false);
    expect(await row(id)).toMatchObject({
      stop_attempts: 0,
      stop_confirmed_at: null,
    });

    await make_due();
    expect(await retry_stops(pg())).toBe(1);
    expect(paypal.cancel_subscription).toHaveBeenCalledTimes(2);
  });

  test("a stop that keeps failing alerts staff once, on failure STOP_ALERT_AFTER, and is still retried", async () => {
    const id = await seed();
    stripe.subscriptions.cancel.mockRejectedValue(new Error("stripe down"));
    await hold_stop(pg(), id, { kind: "stripe_subscription", id: "sub_1" });

    const fail_once = async () => {
      await make_due();
      await retry_stops(pg());
    };
    for (let i = 0; i < STOP_ALERT_AFTER - 1; i++) await fail_once();
    expect(send_alert).not.toHaveBeenCalled();
    await fail_once();
    expect(send_alert).toHaveBeenCalledOnce();
    await fail_once();
    await fail_once();

    expect(stripe.subscriptions.cancel).toHaveBeenCalledTimes(
      STOP_ALERT_AFTER + 2
    );
    expect(send_alert).toHaveBeenCalledOnce();
    expect(send_alert.mock.calls[0]![0]).toMatchObject({
      type: "ERROR",
      body: expect.stringContaining("sub_1"),
    });

    stripe.subscriptions.cancel.mockResolvedValue({ status: "canceled" });
    await make_due();
    expect(await retry_stops(pg())).toBe(1);
    expect(send_alert).toHaveBeenCalledOnce();
  });

  test("the sweep starts no stop past its budget, and the rest stay due for the next tick", async () => {
    const npo = (await seed_npo(db(), { registration_number: "EIN-1" }))!;
    for (const n of [1, 2, 3]) {
      const id = await seed_partner_recurring(db(), {
        npo_id: npo.id,
        donation_id: `don-${n}`,
      });
      await hold_stop(pg(), id, {
        kind: "stripe_subscription",
        id: `sub_${n}`,
      });
    }
    await make_due();
    let clock = 0;
    // each stop is slow enough to spend the whole budget
    stripe.subscriptions.cancel.mockImplementation(async () => {
      clock += STOP_BUDGET_MS;
      return { status: "canceled" };
    });

    expect(await retry_stops(pg(), { now: () => clock })).toBe(1);
    expect(stripe.subscriptions.cancel).toHaveBeenCalledOnce();

    expect(await retry_stops(pg(), { now: () => clock })).toBe(1);
    expect(await retry_stops(pg())).toBe(1);
    expect(stripe.subscriptions.cancel).toHaveBeenCalledTimes(3);
  });

  test("a stop just held is left to the after-commit try, so a sweep in between does not try it too", async () => {
    const id = await seed();
    await hold_stop(pg(), id, { kind: "stripe_subscription", id: "sub_1" });

    expect(await retry_stops(pg())).toBe(0);
    expect(stripe.subscriptions.cancel).not.toHaveBeenCalled();

    stripe.subscriptions.cancel.mockRejectedValueOnce(new Error("down"));
    expect(await try_stop(pg(), id)).toBe(false);
    expect((await row(id)).stop_attempts).toBe(1);
  });

  test("a try whose first read loses the connection answers not stopped, and leaves the stop to the sweep", async () => {
    const id = await seed();
    await hold_stop(pg(), id, { kind: "stripe_subscription", id: "sub_1" });
    const dropped = new Proxy(pg(), {
      get: (target, prop, receiver) =>
        prop === "select"
          ? () => ({
              from: () => ({
                where: () =>
                  Promise.reject(
                    new Error("Connection terminated unexpectedly")
                  ),
              }),
            })
          : Reflect.get(target, prop, receiver),
    });

    await expect(try_stop(dropped, id)).resolves.toBe(false);

    expect(report_error).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Connection terminated unexpectedly",
      }),
      expect.objectContaining({ rec_id: id })
    );
    expect(stripe.subscriptions.cancel).not.toHaveBeenCalled();
    await make_due();
    expect(await retry_stops(pg())).toBe(1);
  });

  test("the alert fires on the failure that makes the count STOP_ALERT_AFTER, counting another worker's failure meanwhile", async () => {
    const id = await seed();
    stripe.subscriptions.cancel.mockRejectedValue(new Error("stripe down"));
    await hold_stop(pg(), id, { kind: "stripe_subscription", id: "sub_1" });
    for (let i = 0; i < STOP_ALERT_AFTER - 2; i++) {
      await make_due();
      await retry_stops(pg());
    }
    expect(send_alert).not.toHaveBeenCalled();

    // read at STOP_ALERT_AFTER - 2; a worker failing alongside lands first
    stripe.subscriptions.cancel.mockImplementationOnce(async () => {
      await db()
        .update(partner_recurring)
        .set({ stop_attempts: sql`${partner_recurring.stop_attempts} + 1` });
      throw new Error("stripe down");
    });
    expect(await try_stop(pg(), id)).toBe(false);

    expect((await row(id)).stop_attempts).toBe(STOP_ALERT_AFTER);
    expect(send_alert).toHaveBeenCalledOnce();
    expect(send_alert.mock.calls[0]![0]).toMatchObject({
      body: expect.stringContaining(`has failed ${STOP_ALERT_AFTER} times`),
    });
  });

  test("an alert that could not be sent is unclaimed only for the target it was about", async () => {
    const id = await seed();
    stripe.subscriptions.cancel.mockRejectedValue(new Error("stripe down"));
    await hold_stop(pg(), id, { kind: "stripe_subscription", id: "sub_1" });
    await db()
      .update(partner_recurring)
      .set({ stop_attempts: STOP_ALERT_AFTER - 1 });
    // a newer target is held, and alerted, while the old one's alert is out
    send_alert.mockImplementationOnce(async () => {
      await hold_stop(pg(), id, { kind: "stripe_subscription", id: "sub_2" });
      await db()
        .update(partner_recurring)
        .set({ stop_alerted_at: sql`now()` });
      throw new Error("slack down");
    });

    expect(await try_stop(pg(), id)).toBe(false);

    expect(await row(id)).toMatchObject({ stop_id: "sub_2" });
    expect((await row(id)).stop_alerted_at).not.toBeNull();
  });

  test("holding a new target replaces the one held, and holding the same one keeps its count", async () => {
    const id = await seed();
    stripe.setupIntents.cancel.mockRejectedValue(new Error("down"));
    await hold_stop(pg(), id, { kind: "stripe_setup_intent", id: "seti_1" });
    await try_stop(pg(), id);

    await hold_stop(pg(), id, { kind: "stripe_setup_intent", id: "seti_1" });
    expect((await row(id)).stop_attempts).toBe(1);

    await hold_stop(pg(), id, { kind: "stripe_subscription", id: "sub_1" });
    expect(await row(id)).toMatchObject({
      stop_kind: "stripe_subscription",
      stop_id: "sub_1",
      stop_attempts: 0,
      stop_last_error: null,
    });
    expect(await try_stop(pg(), id)).toBe(true);
    expect(stripe.subscriptions.cancel).toHaveBeenCalledWith(
      "sub_1",
      expect.anything()
    );
  });
});
