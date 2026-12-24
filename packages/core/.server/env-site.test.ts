import { afterEach, expect, it, vi } from "vitest";

const load = async (ipn_secret: string) => {
  vi.stubEnv("NOWPAYMENTS_IPN_SECRET", ipn_secret);
  vi.resetModules();
  return import("./env-site");
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

it("trims NOWPAYMENTS_IPN_SECRET and refuses a blank one", async () => {
  const site = await load("  ipn-secret\n");
  expect(site.nowpayments_ipn_secret).toBe("ipn-secret");

  await expect(load("   ")).rejects.toThrow(/NOWPAYMENTS_IPN_SECRET/);
});
