import { beforeEach, describe, expect, test, vi } from "vitest";

const refresh_availability = vi.hoisted(() => vi.fn(async () => {}));
const reconcile_events = vi.hoisted(() => vi.fn(async () => 0));
const sweep_events = vi.hoisted(() => vi.fn(async () => ({ tried: 0 })));

vi.mock("$/pg/db", () => ({ db: {} }));
vi.mock("$/partner/deliver", async (actual) => ({
  SWEEP_BUDGET_MS: (await actual<typeof import("$/partner/deliver")>())
    .SWEEP_BUDGET_MS,
  refresh_availability,
  sweep_events,
}));
vi.mock("$/partner/reconcile", () => ({ reconcile_events }));
const wallet_hosts_tick = vi.hoisted(() =>
  vi.fn(async (_db: unknown, _pmd: unknown) => {})
);
const stripe = vi.hoisted(() => ({ paymentMethodDomains: { pmd: true } }));
vi.mock("$/partner/wallet-hosts", () => ({ wallet_hosts_tick }));
vi.mock("$/kit/stripe", () => ({ stripe }));
const refresh_open_coins = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("$/open-coins", () => ({ refresh_open_coins }));
const retry_stops = vi.hoisted(() => vi.fn(async () => 0));
vi.mock("$/partner/recurring-stop", async (actual) => ({
  STOP_BUDGET_MS: (await actual<typeof import("$/partner/recurring-stop")>())
    .STOP_BUDGET_MS,
  retry_stops,
}));

const hosted_endpoint_types = vi.hoisted(() => vi.fn(async () => 0));
vi.mock("$/hosting/endpoint-types", () => ({ hosted_endpoint_types }));
const balance_events = vi.hoisted(() => vi.fn(async () => [] as unknown[]));
vi.mock("$/partner/balance-events", () => ({ balance_events }));
const push_events = vi.hoisted(() => vi.fn(async (_msgs: unknown[]) => {}));
vi.mock("$/partner/events", async (actual) => ({
  ...(await actual<typeof import("$/partner/events")>()),
  push_events,
}));

const { partner_events_tick } = await import("./tick");
const { SWEEP_BUDGET_MS } = await import("$/partner/deliver");
const { STOP_BUDGET_MS } = await import("$/partner/recurring-stop");

// Cloudflare Workers scheduled invocations have a 15-minute (900s) wall-time
// ceiling; keep total pass budgets under 800s with headroom.
const CRON_WALL_BUDGET_MS = 800_000;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("api.cron.partner-events", () => {
  test("retries ended gifts' processor stops, settles wallet hosts on Stripe, reads the coins nowpayments takes, reads every tenant's availability, rebuilds lost events, gives hosted endpoints every type, tells balance changes, then sends what is due", async () => {
    const order: string[] = [];
    retry_stops.mockImplementationOnce(async () => {
      order.push("stops");
      return 0;
    });
    wallet_hosts_tick.mockImplementationOnce(async (_db, pmd) => {
      expect(pmd).toBe(stripe.paymentMethodDomains);
      order.push("wallets");
    });
    refresh_open_coins.mockImplementationOnce(async () => {
      order.push("open coins");
    });
    refresh_availability.mockImplementationOnce(async () => {
      order.push("availability");
    });
    reconcile_events.mockImplementationOnce(async () => {
      order.push("reconcile");
      return 0;
    });
    hosted_endpoint_types.mockImplementationOnce(async () => {
      order.push("hosted types");
      return 0;
    });
    const msg = { kind: "partner-event" };
    balance_events.mockImplementationOnce(async () => {
      order.push("balance");
      return [msg];
    });
    sweep_events.mockImplementationOnce(async () => {
      order.push("sweep");
      return { tried: 0 };
    });

    const ok = await partner_events_tick();

    expect(ok).toBe(true);
    expect(order).toEqual([
      "stops",
      "wallets",
      "open coins",
      "availability",
      "reconcile",
      "hosted types",
      "balance",
      "sweep",
    ]);
    // what the balance pass wrote is pushed
    expect(push_events).toHaveBeenCalledWith([msg]);
  });

  test("stop and open-coin passes that throw do not hold back the other passes, and the tick returns false so the scheduler sees the failure", async () => {
    retry_stops.mockRejectedValueOnce(new Error("stripe is down"));
    refresh_open_coins.mockRejectedValueOnce(new Error("nowpayments is down"));

    const ok = await partner_events_tick();

    expect(ok).toBe(false);
    expect(wallet_hosts_tick).toHaveBeenCalledOnce();
    expect(refresh_open_coins).toHaveBeenCalledOnce();
    expect(refresh_availability).toHaveBeenCalledOnce();
    expect(reconcile_events).toHaveBeenCalledOnce();
    expect(hosted_endpoint_types).toHaveBeenCalledOnce();
    expect(balance_events).toHaveBeenCalledOnce();
    expect(sweep_events).toHaveBeenCalledOnce();
  });

  test("a balance pass that throws still lets the retry sweep run in the same tick, and pushes nothing", async () => {
    balance_events.mockRejectedValueOnce(new Error("db is down"));

    const ok = await partner_events_tick();

    expect(ok).toBe(false);
    expect(hosted_endpoint_types).toHaveBeenCalledOnce();
    expect(push_events).not.toHaveBeenCalled();
    expect(sweep_events).toHaveBeenCalledOnce();
  });

  test("the stop sweep's budget leaves the event sweep its own, with time to spare, inside the cron wall-time ceiling", () => {
    // the spare covers the stop and send in flight at each budget's end, and
    // the wallet, availability and reconcile passes between them
    const spare_ms = 120_000;
    expect(STOP_BUDGET_MS + SWEEP_BUDGET_MS + spare_ms).toBeLessThanOrEqual(
      CRON_WALL_BUDGET_MS
    );
  });
});
