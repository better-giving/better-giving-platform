import { UNSAFE_ErrorResponseImpl as ErrorResponseImpl } from "react-router";
import { describe, expect, test } from "vitest";
import {
  is_rate_limited,
  RATE_LIMIT_MSG,
  rate_limit_form_error,
} from "../rate-limit";

describe("is_rate_limited", () => {
  test("matches a React Router 429 error response", () => {
    expect(
      is_rate_limited(
        new ErrorResponseImpl(
          429,
          "Too Many Requests",
          "Too many requests. Try again in 60 seconds."
        )
      )
    ).toBe(true);
  });

  test.each([
    ["a 403 route error", new ErrorResponseImpl(403, "Forbidden", "blocked")],
    ["a 500 route error", new ErrorResponseImpl(500, "Error", "boom")],
    ["a raw 429 Response", new Response("too many", { status: 429 })],
    ["a plain object with status 429", { status: 429 }],
    ["a plain Error", new Error("429")],
    ["null", null],
  ])("returns false for %s", (_label, value) => {
    expect(is_rate_limited(value)).toBe(false);
  });

  test("builds the root server form error payload with wait-a-minute copy", () => {
    expect(RATE_LIMIT_MSG).toBe(
      "Too many attempts. Wait a minute and try again."
    );
    expect(rate_limit_form_error()).toEqual({
      errors: {
        root: {
          server: {
            type: "value",
            message: "Too many attempts. Wait a minute and try again.",
          },
        },
      },
      receivedValues: {},
    });
  });
});
