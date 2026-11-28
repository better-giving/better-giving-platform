import { beforeEach, describe, expect, test, vi } from "vitest";

const verify_qstash = vi.hoisted(() => vi.fn(async () => ""));
const refresh_availability = vi.hoisted(() => vi.fn(async () => {}));
const sweep_events = vi.hoisted(() => vi.fn(async () => ({ tried: 0 })));

vi.mock("$/kit/queue", () => ({ verify_qstash }));
vi.mock("$/pg/db", () => ({ db: {} }));
vi.mock("$/partner/deliver", () => ({ refresh_availability, sweep_events }));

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
  test("reads every tenant's availability, then sends what is due", async () => {
    const order: string[] = [];
    refresh_availability.mockImplementationOnce(async () => {
      order.push("availability");
    });
    sweep_events.mockImplementationOnce(async () => {
      order.push("sweep");
      return { tried: 0 };
    });

    const res = await tick();

    expect(res.status).toBe(200);
    expect(order).toEqual(["availability", "sweep"]);
  });

  test("a call QStash did not sign does nothing", async () => {
    verify_qstash.mockRejectedValueOnce(new Response("no", { status: 401 }));

    await expect(tick()).rejects.toBeInstanceOf(Response);
    expect(refresh_availability).not.toHaveBeenCalled();
    expect(sweep_events).not.toHaveBeenCalled();
  });
});
