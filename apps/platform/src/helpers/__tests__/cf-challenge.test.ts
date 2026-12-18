import { UNSAFE_ErrorResponseImpl as ErrorResponseImpl } from "react-router";
import { describe, expect, test } from "vitest";
import { cf_block, cf_challenge } from "#/__tests__/fixtures/cf-challenge";
import { is_cf_challenge } from "../cf-challenge";

describe("is_cf_challenge", () => {
  test("is true for the Managed Challenge page", () => {
    expect(is_cf_challenge(cf_challenge())).toBe(true);
  });

  test.each([
    ["a Cloudflare block page", cf_block()],
    [
      "challenge html on a 503",
      new ErrorResponseImpl(
        503,
        "",
        "<script>window._cf_chl_opt = {}</script>"
      ),
    ],
    [
      "a 403 whose data is an object",
      new ErrorResponseImpl(403, "", { _cf_chl_opt: true }),
    ],
    ["a plain Error", new Error("_cf_chl_opt")],
    ["null", null],
  ])("is false for %s", (_, err) => {
    expect(is_cf_challenge(err)).toBe(false);
  });
});
