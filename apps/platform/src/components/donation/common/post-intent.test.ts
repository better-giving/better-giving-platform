import { afterEach, expect, test, vi } from "vitest";
import type { IDonationIntent } from "@/donations";
import { post_intent } from "./post-intent";

const intent: IDonationIntent = {
  via: "card",
  via_extra: "",
  amount: { base: 25, tip: 0, fee_allowance: 0 },
  currency: "USD",
  to_id: 1,
  donor: { email: "donor@example.com" },
  source: "bg-marketplace",
  frequency: "one-time",
};

afterEach(() => {
  vi.unstubAllGlobals();
});

test("overlapping checkouts each keep access to their receipt", async () => {
  vi.stubGlobal("window", { self: globalThis, top: globalThis });
  let grants: string[] = [];
  vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
    // each response replaces the donations cookie using the grants sent with the request.
    const sent = grants;
    const { via } = JSON.parse(String(init.body));
    await Promise.resolve();
    grants = [...sent, via];
    return Response.json({});
  });

  await Promise.all([
    post_intent(intent),
    post_intent({ ...intent, via: "paypal" }),
  ]);
  expect(grants).toEqual(["card", "paypal"]);
});

test.each(["embedded", "unsupported"])(
  "checkout can still submit without Web Locks (%s)",
  async (mode) => {
    const top = mode === "embedded" ? {} : globalThis;
    vi.stubGlobal("window", { self: globalThis, top });
    vi.stubGlobal("navigator", {
      get locks() {
        if (mode === "embedded") throw new DOMException("Access denied");
        return undefined;
      },
    });
    const response = Response.json({ id: "don_1" });
    vi.stubGlobal("fetch", async () => response);
    expect(await post_intent(intent)).toBe(response);
  }
);

test("a lost intent response never triggers another payment request", async () => {
  vi.stubGlobal("window", { self: globalThis, top: globalThis });
  const send = vi.fn().mockRejectedValue(new TypeError("connection lost"));
  vi.stubGlobal("fetch", send);
  await expect(post_intent(intent)).rejects.toThrow("connection lost");
  expect(send).toHaveBeenCalledExactlyOnceWith("/api/donation-intents", {
    method: "POST",
    body: JSON.stringify(intent),
  });
});
