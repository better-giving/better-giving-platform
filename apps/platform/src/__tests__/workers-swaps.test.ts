import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { WORKERS_SWAPS } from "../../plugins/workers-swaps";

const root = resolve(import.meta.dirname, "../..");
const exists = (spec: string) => {
  const path = spec.startsWith("#/")
    ? resolve(root, "src", spec.slice(2))
    : resolve(root, ".server", spec.slice(2));
  return ["", ".ts", ".tsx"].some((ext) => existsSync(path + ext));
};

describe("workers swaps", () => {
  test.each(Object.entries(WORKERS_SWAPS))(
    "%s has its replacement %s on disk",
    (from, to) => {
      // a package specifier (the sentry sdk) has no file of its own
      if (!from.startsWith("#/") && !from.startsWith("$/")) {
        expect(exists(to)).toBe(true);
        return;
      }
      expect(exists(from)).toBe(true);
      expect(exists(to)).toBe(true);
    }
  );

  test("the vercel target sends partner webhooks over https, the cloudflare target over fetch", async () => {
    const send = await import("$/partner/webhook-send");
    const node = await import("$/partner/webhook-transport");
    const workers = await import("$/partner/webhook-transport.workers");
    expect(node.default_transport).toBe(send.https_transport);
    expect(workers.default_transport).toBe(send.fetch_transport);
    expect(WORKERS_SWAPS["$/partner/webhook-transport"]).toBe(
      "$/partner/webhook-transport.workers"
    );
  });

  test("the client ip is read from cf-connecting-ip only on the cloudflare target", async () => {
    const node = await import("#/.server/auth/ip-headers");
    const workers = await import("#/.server/auth/ip-headers.workers");
    expect(node.IP_HEADERS).toEqual(["x-forwarded-for"]);
    expect(workers.IP_HEADERS).toEqual(["cf-connecting-ip", "x-forwarded-for"]);
  });
});
