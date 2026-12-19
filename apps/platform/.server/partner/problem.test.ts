import { describe, expect, test } from "vitest";
import {
  below_minimum,
  PROBLEM_CODES,
  problem,
  provider_error,
  rate_limited,
} from "./problem";

const read = async (res: Response) => ({
  status: res.status,
  type: res.headers.get("content-type"),
  cache: res.headers.get("cache-control"),
  body: await res.json(),
});

describe("problem", () => {
  test.each([
    ["key_invalid", 401],
    ["member_forbidden", 403],
    ["invalid_request", 400],
    ["unprocessable", 422],
    ["not_found", 404],
    ["idempotency_conflict", 409],
    ["fee_not_ready", 409],
    ["authorization_expired", 410],
    ["retention_expired", 410],
    ["delivery_in_flight", 409],
    ["rotation_in_flight", 409],
    ["endpoint_limit", 422],
    ["unsupported", 422],
    ["coin_not_accepted", 422],
    ["above_maximum", 422],
  ] as const)(
    "%s answers %i as uncached problem json",
    async (code, status) => {
      const res = await read(problem(code));
      expect(res).toMatchObject({
        status,
        type: "application/problem+json",
        cache: "no-store",
        body: { code, status, error: { code } },
      });
      expect(res.body.error.message).toEqual(expect.any(String));
    }
  );

  test("fields never replace the code, status or error", async () => {
    const res = await read(
      problem("endpoint_limit", {
        fields: { code: "x", status: 1, error: "y", count: 3 },
      })
    );
    expect(res.body).toMatchObject({
      code: "endpoint_limit",
      status: 422,
      error: { code: "endpoint_limit" },
      count: 3,
    });
  });

  test("fields cannot replace detail or errors either", async () => {
    const res = await read(
      problem("invalid_request", {
        detail: "real detail",
        errors: [{ path: "url", message: "real" }],
        fields: {
          detail: "forged",
          errors: "forged",
          minimum_minor: 1,
          type: "forged",
          title: "forged",
          instance: "forged",
          extra: "kept",
        },
      })
    );
    expect(res.body).toMatchObject({
      detail: "real detail",
      errors: [{ path: "url", message: "real" }],
      extra: "kept",
    });
    for (const k of ["minimum_minor", "type", "title", "instance"]) {
      expect(res.body).not.toHaveProperty(k);
    }
  });

  test("fields ride beside the code", async () => {
    const res = await read(
      problem("endpoint_limit", { fields: { count: 3, limit: 3 } })
    );
    expect(res.body).toMatchObject({
      code: "endpoint_limit",
      count: 3,
      limit: 3,
    });
  });

  // RFC 9110 §11.6.1: a 401 names the scheme that would get in
  test("key_invalid challenges for a bearer key, and no other code does", () => {
    expect(problem("key_invalid").headers.get("www-authenticate")).toBe(
      "Bearer"
    );
    expect(problem("not_found").headers.get("www-authenticate")).toBeNull();
  });

  test("detail replaces the default message, and field errors ride along", async () => {
    const res = await read(
      problem("invalid_request", {
        detail: "amount_minor is a whole number",
        errors: [{ path: "amount_minor", message: "is a whole number" }],
      })
    );
    expect(res.body).toEqual({
      code: "invalid_request",
      status: 400,
      detail: "amount_minor is a whole number",
      errors: [{ path: "amount_minor", message: "is a whole number" }],
      error: {
        code: "invalid_request",
        message: "amount_minor is a whole number",
      },
    });
  });

  test("below_minimum carries minimum_minor", async () => {
    const res = await read(below_minimum(500));
    expect(res).toMatchObject({
      status: 422,
      body: { code: "below_minimum", minimum_minor: 500 },
    });
  });

  test("rate_limited carries retry-after in whole seconds", async () => {
    const res = rate_limited(17);
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("17");
    expect((await res.json()).code).toBe("rate_limited");
  });

  test("provider_error takes its 5xx", async () => {
    expect((await read(provider_error(503))).body).toMatchObject({
      code: "provider_error",
      status: 503,
    });
  });

  // a code is wire contract: dropping or renaming one breaks an integrator
  test("the code set is the contract's", () => {
    expect([...PROBLEM_CODES].sort()).toEqual(
      [
        "key_invalid",
        "member_forbidden",
        "invalid_request",
        "not_found",
        "idempotency_conflict",
        "fee_not_ready",
        "authorization_expired",
        "cursor_expired",
        "retention_expired",
        "delivery_in_flight",
        "rotation_in_flight",
        "unprocessable",
        "unsupported",
        "endpoint_limit",
        "coin_not_accepted",
        "below_minimum",
        "above_maximum",
        "rate_limited",
        "provider_error",
      ].sort()
    );
  });
});
