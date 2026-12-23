import { createHmac } from "node:crypto";
import { describe, expect, test, vi } from "vitest";

const SECRET = vi.hoisted(() => "test-cookie-secret-for-connector-cursors");

vi.mock("../env", () => ({
  app: { cookie_secret: SECRET },
}));

import { decode_list_cursor, encode_list_cursor } from "./cursor";

describe("connector list cursor", () => {
  const ts = "2026-12-01T12:00:00.000Z";

  test("signs with domain-separated APP_COOKIE_SECRET and round-trips", () => {
    const token = encode_list_cursor("gifts:newest", ts, "don-42");
    const [body, sig] = token.split(".");
    const expected = createHmac("sha256", SECRET)
      .update("connector-cursor:")
      .update(body!)
      .digest("base64url");

    expect(sig).toBe(expected);
    expect(decode_list_cursor(token, "gifts:newest")).toEqual({
      v: ts,
      id: "don-42",
    });
  });

  test("rejects tokens signed without domain separation or with another secret", () => {
    const body = Buffer.from(
      JSON.stringify({ o: "gifts:newest", v: ts, i: "don-42" }),
      "utf8"
    ).toString("base64url");

    const undomained = createHmac("sha256", SECRET)
      .update(body)
      .digest("base64url");
    expect(
      decode_list_cursor(`${body}.${undomained}`, "gifts:newest")
    ).toBeNull();

    const other_secret = createHmac("sha256", "different-secret")
      .update("connector-cursor:")
      .update(body)
      .digest("base64url");
    expect(
      decode_list_cursor(`${body}.${other_secret}`, "gifts:newest")
    ).toBeNull();
  });

  test("rejects order mismatch, tampering, oversize tokens, and invalid payloads", () => {
    const token = encode_list_cursor("gifts:newest", ts, "don-42");
    expect(decode_list_cursor(token, "campaigns:newest")).toBeNull();
    expect(decode_list_cursor(`${token}x`, "gifts:newest")).toBeNull();
    expect(decode_list_cursor("no-dot", "gifts:newest")).toBeNull();
    expect(
      decode_list_cursor(
        encode_list_cursor("gifts:newest", ts, "x".repeat(600)),
        "gifts:newest"
      )
    ).toBeNull();

    const sign = (raw: string) => {
      const b = Buffer.from(raw, "utf8").toString("base64url");
      const s = createHmac("sha256", SECRET)
        .update("connector-cursor:")
        .update(b)
        .digest("base64url");
      return `${b}.${s}`;
    };

    expect(decode_list_cursor(sign("{not-json"), "gifts:newest")).toBeNull();
    expect(
      decode_list_cursor(
        sign(JSON.stringify({ o: "gifts:newest", v: "not-a-date", i: "1" })),
        "gifts:newest"
      )
    ).toBeNull();
    expect(
      decode_list_cursor(
        sign(JSON.stringify({ o: "gifts:newest", v: ts, i: "" })),
        "gifts:newest"
      )
    ).toBeNull();
  });
});
