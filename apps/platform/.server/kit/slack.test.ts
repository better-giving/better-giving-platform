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
  test("when SLACK_OPTIONAL is on, a refused token resolves and sends the configured bearer token", async () => {
    env.slack.bot_token = "xoxb-stale";
    env.slack.optional = true;
    const spy = refused();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { fiat_monitor } = await import("./slack");

    await expect(
      fiat_monitor.send_alert({ from: "t", title: "x" })
    ).resolves.toBeInstanceOf(Response);
    expect(spy).toHaveBeenCalledOnce();
    const [, init] = spy.mock.calls[0]!;
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer xoxb-stale"
    );
  });

  test("when SLACK_OPTIONAL is on and bot_token is absent, skips without calling fetch", async () => {
    env.slack.bot_token = undefined;
    env.slack.optional = true;
    const spy = refused();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { fiat_monitor } = await import("./slack");

    await expect(
      fiat_monitor.send_alert({ from: "t", title: "x" })
    ).resolves.toBeInstanceOf(Response);
    expect(spy).not.toHaveBeenCalled();
  });

  test("when SLACK_OPTIONAL is off, a refused token throws", async () => {
    env.slack.bot_token = "xoxb-stale";
    env.slack.optional = false;
    refused();
    const { fiat_monitor } = await import("./slack");

    await expect(
      fiat_monitor.send_alert({ from: "t", title: "x" })
    ).rejects.toThrow("slack invalid_auth");
  });
});
