import { beforeEach, describe, expect, test, vi } from "vitest";

const verify_qstash = vi.hoisted(() => vi.fn(async () => ""));
const refresh_availability = vi.hoisted(() => vi.fn(async () => {}));
const reconcile_events = vi.hoisted(() => vi.fn(async () => 0));
const sweep_events = vi.hoisted(() => vi.fn(async () => ({ tried: 0 })));

vi.mock("$/kit/queue", () => ({ verify_qstash }));
vi.mock("$/pg/db", () => ({ db: {} }));
vi.mock("$/partner/deliver", () => ({ refresh_availability, sweep_events }));
vi.mock("$/partner/reconcile", () => ({ reconcile_events }));
const wallet_hosts_tick = vi.hoisted(() =>
  vi.fn(async (_db: unknown, _pmd: unknown) => {})
);
const stripe = vi.hoisted(() => ({ paymentMethodDomains: { pmd: true } }));
vi.mock("$/partner/wallet-hosts", () => ({ wallet_hosts_tick }));
vi.mock("$/kit/stripe", () => ({ stripe }));

const { action } = await import("./route");

const tick = () =>
  action({
    request: new Request("https://bg.test/api/cron/partner-events", {
      method: "POST",
    }),
  } as never) as Promise<Response>;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("api.cron.partner-events", () => {
  test("settles wallet hosts on Stripe, reads every tenant's availability, rebuilds lost events, then sends what is due", async () => {
    const order: string[] = [];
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

    const res = await tick();

    expect(res.status).toBe(200);
    expect(order).toEqual(["wallets", "availability", "reconcile", "sweep"]);
  });

  test("a call QStash did not sign does nothing", async () => {
    verify_qstash.mockRejectedValueOnce(new Response("no", { status: 401 }));

    await expect(tick()).rejects.toBeInstanceOf(Response);
    expect(wallet_hosts_tick).not.toHaveBeenCalled();
    expect(refresh_availability).not.toHaveBeenCalled();
    expect(reconcile_events).not.toHaveBeenCalled();
    expect(sweep_events).not.toHaveBeenCalled();
  });
});
