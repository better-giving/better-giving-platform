import { describe, expect, test } from "vitest";
import { not_funded_reason } from "./transfer";

describe("not_funded_reason", () => {
  test("extracts Wise error code and message from JSON response body", () => {
    const body = JSON.stringify({
      errors: [
        {
          code: "error.route.not.supported",
          message: "Sorry, you can't send between these currencies right now.",
        },
      ],
    });
    expect(not_funded_reason(body, "quote")).toBe(
      "quote: error.route.not.supported: Sorry, you can't send between these currencies right now."
    );
  });

  test("formats Wise transfer.errors arrays without [object Object]", () => {
    expect(
      not_funded_reason(
        [
          { code: "error.quote.expired" },
          { code: "error.limit", message: "Daily limit exceeded" },
        ],
        "transfer"
      )
    ).toBe("transfer: error.quote.expired; error.limit: Daily limit exceeded");
  });

  test("falls through when errors array is empty", () => {
    expect(not_funded_reason({ errors: [] })).toBe("unknown error");
    expect(
      not_funded_reason({
        errors: [],
        error: "invalid_grant",
        error_description: "Token expired",
      })
    ).toBe("invalid_grant: Token expired");
  });

  test("formats OAuth, nested error objects, and Error instances", () => {
    expect(
      not_funded_reason(
        new Error("funding failed balance.insufficient"),
        "fund"
      )
    ).toBe("fund: funding failed balance.insufficient");
    expect(not_funded_reason(new Error(""))).toBe("Error");
    expect(not_funded_reason({ error: "invalid_grant" })).toBe("invalid_grant");
    expect(
      not_funded_reason({
        error: { code: "E_ROUTE", message: "Route paused" },
      })
    ).toBe("E_ROUTE: Route paused");
  });

  test("handles raw text, malformed JSON, and empty or nullish values", () => {
    expect(
      not_funded_reason("502 Bad Gateway\nupstream down", "recipient")
    ).toBe("recipient: 502 Bad Gateway upstream down");
    expect(not_funded_reason("{not valid json")).toBe("{not valid json");
    expect(not_funded_reason("")).toBe("unknown error");
    expect(not_funded_reason(null)).toBe("unknown error");
    expect(not_funded_reason(undefined)).toBe("unknown error");
  });

  test("never throws or emits [object Object] on circular objects or arrays", () => {
    const circ: Record<string, unknown> = {};
    circ.self = circ;
    expect(not_funded_reason(circ, "quote")).toBe("quote: unknown error");
    expect(not_funded_reason([circ], "transfer")).toBe(
      "transfer: unknown error"
    );
  });

  test("truncates oversized bodies cleanly to 500 characters", () => {
    const out = not_funded_reason("x".repeat(600), "quote");
    expect(out.length).toBe(500);
    expect(out.startsWith("quote: ")).toBe(true);
    expect(out.endsWith("...")).toBe(true);
  });
});
