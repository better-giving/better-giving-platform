import { describe, expect, it, vi } from "vitest";

// the cloudflare build's swap, applied by hand
vi.mock(
  "#/.server/auth/ip-headers",
  () => import("#/.server/auth/ip-headers.workers")
);

const { client_ip } = await import("./rate-limit");

const of = (init: Record<string, string>) => client_ip(new Headers(init));

describe("client_ip on the cloudflare target", () => {
  it("reads cf-connecting-ip", () => {
    expect(of({ "cf-connecting-ip": "203.0.113.7" })).toBe("203.0.113.7");
  });

  it("prefers it over x-forwarded-for", () => {
    expect(
      of({
        "cf-connecting-ip": "203.0.113.7",
        "x-forwarded-for": "198.51.100.9",
      })
    ).toBe("203.0.113.7");
  });

  it("falls back to x-forwarded-for when cf-connecting-ip is absent or not an address", () => {
    expect(of({ "x-forwarded-for": "198.51.100.9" })).toBe("198.51.100.9");
    expect(
      of({ "cf-connecting-ip": "nope", "x-forwarded-for": "198.51.100.9" })
    ).toBe("198.51.100.9");
  });

  it("keys an ipv6 client by its /64 and a chain as unknown", () => {
    expect(of({ "cf-connecting-ip": "2001:db8:85a3:12::1" })).toBe(
      of({ "cf-connecting-ip": "2001:db8:85a3:12:ffff::2" })
    );
    expect(of({ "cf-connecting-ip": "203.0.113.7, 198.51.100.9" })).toBeNull();
  });
});
