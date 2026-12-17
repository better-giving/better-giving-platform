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
const retry_stops = vi.hoisted(() => vi.fn(async () => 0));
vi.mock("$/partner/recurring-stop", async (actual) => ({
  STOP_BUDGET_MS: (await actual<typeof import("$/partner/recurring-stop")>())
    .STOP_BUDGET_MS,
  retry_stops,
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
  test("retries ended gifts' processor stops, settles wallet hosts on Stripe, reads every tenant's availability, rebuilds lost events, then sends what is due", async () => {
    const order: string[] = [];
    retry_stops.mockImplementationOnce(async () => {
      order.push("stops");
      return 0;
    });
    wallet_hosts_tick.mockImplementationOnce(async (_db, pmd) => {
      expect(pmd).toBe(stripe.paymentMethodDomains);
      order.push("wallets");
    });
    refresh_availability.mockImplementationOnce(async () => {
      order.push("availability");
    });
    reconcile_events.mockImplementationOnce(async () => {
      order.push("reconcile");
      return 0;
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
      "availability",
      "reconcile",
      "sweep",
    ]);
  });

  test("a stop pass that throws does not hold back the other passes, and the tick returns false so the scheduler sees the failure", async () => {
    retry_stops.mockRejectedValueOnce(new Error("stripe is down"));

    const ok = await partner_events_tick();

    expect(ok).toBe(false);
    expect(wallet_hosts_tick).toHaveBeenCalledOnce();
    expect(refresh_availability).toHaveBeenCalledOnce();
    expect(reconcile_events).toHaveBeenCalledOnce();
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
