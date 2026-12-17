import { afterEach, describe, expect, test, vi } from "vitest";

const env = vi.hoisted(() => ({
  slack: {
    bot_token: "xoxb-stale" as string | undefined,
    optional: true,
  },
}));
vi.mock("../env", () => env);

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

const refused = () =>
  vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(Response.json({ ok: false, error: "invalid_auth" }));

describe("the server's slack bots", () => {
  test("when SLACK_OPTIONAL is on, a refused token resolves", async () => {
    env.slack.optional = true;
    refused();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { fiat_monitor } = await import("./slack");

    await expect(
      fiat_monitor.send_alert({ from: "t", title: "x" })
    ).resolves.toBeInstanceOf(Response);
  });

  test("when SLACK_OPTIONAL is off, a refused token throws", async () => {
    env.slack.optional = false;
    refused();
    const { fiat_monitor } = await import("./slack");

    await expect(
      fiat_monitor.send_alert({ from: "t", title: "x" })
    ).rejects.toThrow("slack invalid_auth");
  });
});
