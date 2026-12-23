import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { operations } from "../openapi/spec";

const setup_sentry = vi.hoisted(() => vi.fn());
vi.mock("#/errors/sentry-setup.server", () => ({ setup_sentry }));
const report_error = vi.hoisted(() => vi.fn());
vi.mock("#/errors/report", () => ({ report_error }));
// no call here signs in, so none may reach the database
vi.mock("../pg/db", () => ({ db: {} }));
// the one route here with a param where its siblings have a fixed segment. the
// stand-in names itself and what it was called with
const bank = vi.hoisted(() =>
  vi.fn(
    async (p: { params: { bank_id: string }; context: { npo_id?: number } }) =>
      Response.json({ bank: p.params.bank_id, npo_id: p.context.npo_id })
  )
);
vi.mock("./routes/dashboard.banking.$bank_id", () => ({
  loader: bank,
  action: bank,
}));

const { partner_api } = await import("./app");
const setups_on_load = setup_sentry.mock.calls.length;

const call = (
  method: string,
  path: string,
  o: { npo_id?: number; headers?: Record<string, string> } = {}
) =>
  partner_api.fetch(
    new Request(`https://x.test/api/partner/v1${path}`, {
      method,
      headers: o.headers,
      ...(["GET", "HEAD", "OPTIONS"].includes(method) ? {} : { body: "{}" }),
    }),
    { npo_id: o.npo_id }
  );

interface IRouteModule {
  loader(): Promise<Response>;
  action(): Promise<Response>;
}
const modules = import.meta.glob<IRouteModule>([
  "./routes/*.ts",
  "!./routes/*.test.ts",
]);
/** every documented call, with `x1` for each param, and the module it names */
const documented = operations()
  .filter((o) => o.route.startsWith("partner-api/"))
  .map((o) => ({
    method: o.method.toUpperCase(),
    path: o.path.replace("/api/partner/v1", "").replace(/\{\w+\}/g, "x1"),
    params: Object.fromEntries(
      [...o.path.matchAll(/\{(\w+)\}/g)].map(([, name]) => [name, "x1"])
    ),
    file: `${o.route.replace("partner-api/", "./")}.ts`,
  }))
  // the stand-in's own route, called below
  .filter((o) => o.path !== "/dashboard/banking/x1");

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  vi.restoreAllMocks();
});

test("loading the app sets up error reporting", () => {
  expect(setups_on_load).toBe(1);
});

describe("routing", () => {
  // guards the order of ROUTES too: a fixed segment below the param beside it
  // would reach the param's module
  test.each(documented)(
    "$method $path reaches the module documented for it, and needs a key",
    async ({ method, path, params, file }) => {
      const handler = vi.spyOn(
        await modules[file](),
        method === "GET" ? "loader" : "action"
      );

      const res = await call(method, path);

      expect(handler).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ params })
      );
      expect(res.status).toBe(401);
      expect(res.headers.get("content-type")).toBe("application/problem+json");
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
  );

  test.each(["GET", "POST", "PUT", "PATCH", "DELETE"])(
    "%s reaches a route with its param decoded and the call's nonprofit",
    async (method) => {
      const res = await call(method, "/dashboard/banking/a%20b%2Fc", {
        npo_id: 7,
      });
      expect(await res.json()).toEqual({ bank: "a b/c", npo_id: 7 });
    }
  );

  test("a trailing slash reaches the same route", async () => {
    const res = await call("GET", "/dashboard/banking/101/");
    expect(await res.json()).toEqual({ bank: "101" });
  });

  test("HEAD answers as GET does, without the body", async () => {
    const res = await call("HEAD", "/balance");
    expect(res.status).toBe(401);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
    expect(await res.text()).toBe("");
  });
});

describe("refusals", () => {
  test.each([
    ["GET", "/no-such-endpoint"],
    ["POST", "/no-such-endpoint"],
    ["GET", "/balance/extra"],
    ["GET", "/"],
  ])("%s %s, an unknown path, is the api's own 404", async (method, path) => {
    const res = await call(method, path);
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      error: {
        code: "not_found",
        message: "No API endpoint matches this path.",
      },
    });
  });

  test("a method the route does not serve is the route's own 404", async () => {
    const res = await call("DELETE", "/balance");
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
  });

  test("a throw is answered as a problem, and reported without the request's headers", async () => {
    const error = new Error("boom");
    bank.mockRejectedValueOnce(error);

    const res = await call("GET", "/dashboard/banking/101?key=secret", {
      headers: { authorization: "Bearer secret" },
    });

    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({
      code: "provider_error",
      status: 500,
    });
    expect(report_error).toHaveBeenCalledExactlyOnceWith(error, {
      where: "partner",
      method: "GET",
      path: "/api/partner/v1/dashboard/banking/101",
    });
  });
});
