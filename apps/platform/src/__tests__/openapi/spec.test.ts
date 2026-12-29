import { existsSync, readdirSync, readFileSync } from "node:fs";
import { toJsonSchema } from "@valibot/to-json-schema";
import { eq } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import {
  donation_amounts,
  whole_dollar_amounts,
} from "#/components/donation/common/amounts";
import { fee_terms } from "@/donations/form-terms";
import { API_ERROR_STATUS } from "@/helpers/api-error";
import { rd } from "@/helpers/decimal";
import { min_fee_allowance } from "@/helpers/donation";
import { npo_ref } from "@/npo/schema";
import { seed_npo, seed_user } from "$/__tests__/fixtures/funds";
import { seed_partner } from "$/__tests__/fixtures/partner";
import { reset_rate_limits } from "$/auth/rate-limit";
import { CONNECTOR_ACTIONS } from "$/connector/actions";
import { BODY_KEYS, EXPECTED_VERSION, QUERY_PARAMS } from "$/connector/inputs";
import { PROBLEM_CODES } from "$/connector/problem";
import {
  EXCLUDED,
  type IOperation,
  openapi_doc,
  operations,
} from "$/openapi/spec";
import { wire_schema } from "$/openapi/wire-schema";
import {
  account_row,
  composition_row,
  performance_row,
  held_row,
  sent_row,
} from "$/partner/dashboard/rows";
import { AllocationBody } from "$/partner/dashboard/writes";
import { EVENT_TYPES } from "$/partner/event-types";
import { mint_key } from "$/partner/keys";
import { MembersBody } from "$/partner/members";
import {
  emit_payment_event,
  emit_payment_updated,
  emit_payout_returned,
  emit_payout_settled,
  emit_reversal_event,
} from "$/partner/payment-events";
import {
  PROBLEM_CODES as PARTNER_PROBLEM_CODES,
  rate_limited,
} from "$/partner/problem";
import { RAIL_STATES, RAILS, readiness } from "$/partner/readiness";
import type { PayoutBlocked } from "$/payouts/balances";
import { bal_txs } from "$/pg/schema/bal-tx";
import { bank_change_requests, banking_apps } from "$/pg/schema/banking";
import { connector_keys } from "$/pg/schema/connector";
import { dists } from "$/pg/schema/dist";
import { donation_settlements, donations } from "$/pg/schema/donation";
import { nav_holders, nav_log_positions, nav_logs } from "$/pg/schema/nav";
import { npos } from "$/pg/schema/npo";
import { owed_amounts, owed_entries, owed_notices } from "$/pg/schema/owed";
import {
  partner_events,
  partner_tenants,
  WEBHOOK_RESULTS,
  WEBHOOK_STATES,
} from "$/pg/schema/partner";
import { payouts, settlements } from "$/pg/schema/payout";
import { referrer_payouts } from "$/pg/schema/referrer";
import { create_test_db, type TestDb } from "$/pg/test-utils/pglite";
import { read_only } from "$/public-api";
import {
  seed_hosted_member,
  site_get,
  site_write,
} from "../../../../partner-api/src/__tests__/fixtures/partner-dashboard";

// the partner routes read the database through `$/pg/db`: a pglite one
const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const report_error = vi.hoisted(() => vi.fn());
vi.mock("$/pg/db", () => ({
  db: new Proxy(
    {},
    {
      get(_, prop) {
        const real = test_db.current?.db;
        if (!real) throw new Error("test_db not initialized");
        return (real as any)[prop];
      },
    }
  ),
}));
vi.mock("@/errors/report", () => ({
  report_error,
  report_degraded: vi.fn(),
  report_degraded_null: () => null,
}));
// the bank-method body below exercises the Wise-outage branch
vi.mock("$/kit/wise", () => ({
  wise: { v2_account: async () => Promise.reject(new Error("wise down")) },
}));
// the private bucket, in memory: the statement upload's answer is what an
// application then names
vi.mock("$/blob-store", async () => {
  const { r2_store } = await import("$/r2-store");
  const kept = new Map<string, { bytes: Blob; type: string | undefined }>();
  const bucket = {
    get: async (key: string) => {
      const hit = kept.get(key);
      return hit
        ? { body: hit.bytes.stream(), httpMetadata: { contentType: hit.type } }
        : null;
    },
    put: async (
      key: string,
      value: Blob,
      o?: { httpMetadata?: { contentType?: string } }
    ) => {
      if (kept.has(key)) return null;
      kept.set(key, { bytes: value, type: o?.httpMetadata?.contentType });
      return {};
    },
    delete: async (key: string) => {
      kept.delete(key);
    },
  };
  return r2_store({
    public_bucket: () => bucket,
    private_bucket: () => bucket,
    public_base: () => "https://uploads.test",
  });
});

const ROUTES_DIR = new URL("../../routes/", import.meta.url);
const PARTNER_ROUTES_DIR = new URL(
  "../../../../partner-api/src/routes/",
  import.meta.url
);
const CONNECTOR_DIR = new URL(
  "../../../../../packages/core/.server/connector/",
  import.meta.url
);

type Handler = (args: unknown) => Response | Promise<Response>;
type RouteModule = { loader?: Handler; action?: Handler };
const modules = import.meta.glob<RouteModule>([
  "../../routes/api.*.ts",
  "../../routes/connector.v1.*.ts",
  "../../../../partner-api/src/routes/*.ts",
  "!**/*.test.ts",
]);
const PARTNER_ID = "partner-api/routes/";
/** the file a route id names, from here */
const route_file = (id: string) =>
  id.startsWith(PARTNER_ID)
    ? `../../../../partner-api/src/routes/${id.slice(PARTNER_ID.length)}.ts`
    : `../../routes/${id}.ts`;
const route_module = (id: string) => modules[route_file(id)]();
const source_of = (path: string, base: string | URL = import.meta.url) =>
  readFileSync(new URL(path, base), "utf8");

const connector_sources = readdirSync(CONNECTOR_DIR)
  .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
  .map((f) =>
    readFileSync(new URL(f, CONNECTOR_DIR), "utf8").replace(
      /\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm,
      ""
    )
  );

/** a handler whose body reads its key set from a helper it calls */
const OWNING_FUNCTION: Record<string, string> = {
  create_campaign: "insert_campaign",
  create_form: "insert_form",
  list_recurring_gifts: "list_recurring",
};

/** which `<table>.<action>` sets the action's own handler body names,
 * comments excluded: a swapped or missing reference shows here */
const refs_in = (action: string, table: "QUERY_PARAMS" | "BODY_KEYS") => {
  const fn = OWNING_FUNCTION[action] ?? action;
  const head = new RegExp(`^(export )?(async )?function ${fn}\\(`, "m");
  const owners = connector_sources.filter((t) => head.test(t));
  expect(owners, `one function ${fn}`).toHaveLength(1);
  const text = owners[0];
  const from = text.search(head);
  const body = text.slice(from, text.indexOf("\n}\n", from));
  return [...body.matchAll(new RegExp(`${table}\\.(\\w+)`, "g"))].map(
    (m) => m[1]
  );
};

/** route module extensions recognized by `@react-router/fs-routes` */
const ROUTE_MODULE_EXTS = [".js", ".jsx", ".ts", ".tsx", ".md", ".mdx"];

/** whether a folder under src/routes holds a React Router route module */
const has_route_module = (dir: string) =>
  ROUTE_MODULE_EXTS.some(
    (ext) =>
      existsSync(new URL(`${dir}/route${ext}`, ROUTES_DIR)) ||
      existsSync(new URL(`${dir}/index${ext}`, ROUTES_DIR))
  );

const partner_route_ids = () =>
  readdirSync(PARTNER_ROUTES_DIR)
    .filter((f) => !f.endsWith(".test.ts"))
    .map((f) => `partner-api/routes/${f.replace(/\.ts$/, "")}`);

/** route ids under the documented prefixes: a file's name without its
 * extension, or a folder route's name */
const api_route_ids = () =>
  readdirSync(ROUTES_DIR, { withFileTypes: true })
    .filter((e) => /^(api|connector\.v1)\./.test(e.name))
    .filter((e) => !/\.test\.tsx?$/.test(e.name))
    .filter((e) => !e.isDirectory() || has_route_module(e.name))
    .map((e) => (e.isDirectory() ? e.name : e.name.replace(/\.tsx?$/, "")));

/** operations whose route never refuses a request, so their only error is a
 * throw's 500; the api_error-codes test below confirms they send no 4xx */
const REFUSES_NOTHING = [
  "list_currencies",
  "search_tickers",
  "search_tokens",
  "list_top_countries",
];

type Json = Record<string, unknown>;
const doc = openapi_doc("https://better.giving");
type Param = { name: string; in: string; schema: unknown };
const op_of = (id: string) => {
  const found = operations().find((o) => o.op.operationId === id);
  if (!found) throw new Error(`no operation ${id}`);
  return found.op as {
    parameters?: Param[];
    responses?: Record<string, unknown>;
    requestBody?: {
      required: boolean;
      content: Record<string, { schema: { properties?: object } }>;
    };
  };
};
const params_in = (id: string, where: string) =>
  (op_of(id).parameters ?? []).filter((p) => p.in === where);

/** the surface an operation belongs to: its one tag */
const surface_of = (o: IOperation) => (o.op.tags as string[])[0];
const of_surface = (surface: string) =>
  operations().filter((o) => surface_of(o) === surface);

const call = (handler: Handler, method: string, path: string) =>
  handler({
    request: new Request(`https://bg.test${path.replace(/\{id\}/, "x1")}`, {
      method: method.toUpperCase(),
      ...(method === "get" ? {} : { body: "{}" }),
      headers: { "x-forwarded-for": "203.0.113.9" },
    }),
    params: { id: "x1" },
    context: {},
  });

type Db = Parameters<typeof mint_key>[0];
const as_db = (x: unknown) => x as Db;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);
afterAll(async () => {
  await test_db.current?.client.close();
});
beforeEach(() => {
  reset_rate_limits();
  report_error.mockReset();
});

/** a nonprofit with a live key, its own email and registration number so a
 * test can seed one without meeting another's rows */
const keyed_npo = async (tag: string) => {
  const { db } = test_db.current!;
  const staff = (await seed_user(db, `${tag}@test.com`))!;
  const npo = (await seed_npo(db, { registration_number: `EIN-${tag}` }))!;
  const key = await mint_key(as_db(db), {
    npo_id: npo.id,
    minted_by: staff.id,
  });
  return { npo, key };
};

describe("openapi drift", () => {
  test("every api.*, connector.v1.* and partner api route is documented or excluded", () => {
    const documented = new Set(operations().map((o) => o.route));
    const ids = [...api_route_ids(), ...partner_route_ids()];
    expect(
      ids.filter((id) => !documented.has(id) && !(id in EXCLUDED))
    ).toEqual([]);
    expect(
      [...documented, ...Object.keys(EXCLUDED)].filter(
        (id) => !ids.includes(id)
      )
    ).toEqual([]);
  });

  test("every connector action is one operation", () => {
    const connector_ids = operations()
      .filter((o) => o.route.startsWith("connector.v1."))
      .map((o) => o.op.operationId);
    expect([...connector_ids].sort()).toEqual([...CONNECTOR_ACTIONS].sort());
  });

  test("every operation is on exactly one surface, and its route is under that surface's prefix", () => {
    const prefix: Record<string, RegExp> = {
      public: /^api\./,
      connector: /^connector\.v1\./,
      partner: /^partner-api\/routes\//,
    };
    for (const o of operations()) {
      expect(o.op.tags, o.op.operationId).toHaveLength(1);
      expect(o.route, o.op.operationId).toMatch(prefix[surface_of(o)]);
    }
  });

  test("each public operation is a GET its route's loader serves", async () => {
    for (const o of of_surface("public")) {
      const mod = await route_module(o.route);
      expect(o.method, o.route).toBe("get");
      expect(mod.loader, o.route).toBeTypeOf("function");
      expect(mod.action, o.route).toBe(read_only);
    }
  });

  test("a connector route serves exactly its documented methods", async () => {
    const by_route = new Map<string, IOperation[]>();
    for (const o of operations()) {
      if (!o.route.startsWith("connector.v1.")) continue;
      by_route.set(o.route, [...(by_route.get(o.route) ?? []), o]);
    }
    for (const [route, ops] of by_route) {
      const mod = await route_module(route);
      for (const method of ["get", "post", "patch"]) {
        const handler = method === "get" ? mod.loader : mod.action;
        if (!handler) throw new Error(`${route} has no ${method} handler`);
        const op = ops.find((o) => o.method === method);
        const res = await call(handler, method, op?.path ?? `/${route}`);
        const { code } = await res.json();
        const label = `${method} ${route}`;
        if (!op) {
          expect([res.status, code], label).toEqual([404, "unknown_action"]);
        } else if (op.op.operationId === "hello") {
          expect(res.status, label).toBe(200);
        } else if (op.op.operationId === "exchange") {
          expect([res.status, code], label).toEqual([400, "code_invalid"]);
        } else {
          // keyed: reached the key check, so the method is served
          expect(op.op.security, label).toEqual([{ connectorKey: [] }]);
          expect([res.status, code], label).toEqual([401, "key_refused"]);
        }
      }
    }
  });

  test("each documented query and body key set is the one its own handler refuses against", () => {
    for (const [action, keys] of Object.entries(QUERY_PARAMS)) {
      expect(
        params_in(action, "query").map((p) => p.name),
        action
      ).toEqual([...keys]);
      expect(refs_in(action, "QUERY_PARAMS"), action).toEqual([action]);
    }
    for (const [action, keys] of Object.entries(BODY_KEYS)) {
      const schema = op_of(action).requestBody?.content["application/json"]
        .schema as { properties: object; additionalProperties: boolean };
      expect(Object.keys(schema.properties), action).toEqual([...keys]);
      expect(schema.additionalProperties, action).toBe(false);
      expect(refs_in(action, "BODY_KEYS"), action).toEqual([action]);
    }
  });

  test("get_block_catalog refuses a parameter its documented set lacks", async () => {
    const { get_block_catalog } = await import("$/connector/reads");
    expect(QUERY_PARAMS.get_block_catalog).toEqual([]);
    const res = get_block_catalog(new URL("https://bg.test/x?stray=1"));
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      code: "invalid",
      errors: [{ path: "stray", message: "is not a parameter of this action" }],
    });
    expect(get_block_catalog(new URL("https://bg.test/x")).status).toBe(200);
  });

  test("a create replayed under its Idempotency-Key documents the replay's 200", () => {
    for (const id of ["create_campaign", "create_form"]) {
      expect(Object.keys(op_of(id).responses ?? {}), id).toEqual(
        expect.arrayContaining(["200", "201"])
      );
    }
    // no idempotency record: every call issues a fresh link
    expect(op_of("create_photo_upload_link").responses).not.toHaveProperty(
      "200"
    );
  });

  test("an Idempotency-Key header that's sent can be refused with a 400", () => {
    for (const o of operations()) {
      const sends = (o.op.parameters as Param[] | undefined)?.some(
        (p) => p.name === "Idempotency-Key"
      );
      if (sends)
        expect(
          op_of(o.op.operationId).responses,
          o.op.operationId
        ).toHaveProperty("400");
    }
  });

  test("a write that reads no body at all as {} doesn't require one", () => {
    for (const o of operations()) {
      const body = op_of(o.op.operationId).requestBody;
      if (!body || o.route === "connector.v1.exchange") continue;
      const optional = ["end_campaign", "publish_campaign"].includes(
        o.op.operationId
      );
      expect(body.required, o.op.operationId).toBe(!optional);
    }
    for (const action of ["end_campaign", "publish_campaign"]) {
      expect(source_of("campaign-writes.ts", CONNECTOR_DIR)).toMatch(
        new RegExp(
          `function ${action}\\([\\s\\S]*?read_body\\(request, \\{ allow_empty: true \\}\\)`
        )
      );
    }
  });

  test("expected_version carries the pattern the route enforces", () => {
    for (const id of ["update_campaign_settings", "update_campaign_blocks"]) {
      const schema = op_of(id).requestBody?.content["application/json"]
        .schema as { properties: Record<string, { pattern?: string }> };
      expect(schema.properties.expected_version.pattern, id).toBe(
        EXPECTED_VERSION.source
      );
    }
    expect(source_of("campaign-writes.ts", CONNECTOR_DIR)).toContain(
      "EXPECTED_VERSION.test("
    );
  });

  test("a partner operation is keyed, and its route answers not_found to a method it does not document", async () => {
    const partner = of_surface("partner");
    expect(partner.length).toBeGreaterThan(0);
    for (const o of partner) {
      const mod = await route_module(o.route);
      expect(["get", "post", "put", "patch", "delete"], o.route).toContain(
        o.method
      );
      expect(o.op.security, o.route).toEqual([{ partnerKey: [] }]);
      if (!mod.loader || !mod.action) throw new Error(`${o.route} handlers`);
      // a get is served by the loader, every other method by the action
      const served = o.method === "get" ? mod.loader : mod.action;
      const keyless = await call(served, o.method, o.path);
      expect([keyless.status, (await keyless.json()).code]).toEqual([
        401,
        "key_invalid",
      ]);
      // what the route documents, on any of its paths, is the only thing it
      // serves: a method it does not is not_found before any key is read
      const documented = new Set(
        partner.filter((p) => p.route === o.route).map((p) => p.method)
      );
      const refusals: [Handler, string][] = [];
      if (!documented.has("get")) refusals.push([mod.loader, "get"]);
      const spare = ["post", "put", "patch", "delete"].find(
        (m) => !documented.has(m as never)
      );
      if (spare) refusals.push([mod.action, spare]);
      for (const [handler, method] of refusals) {
        const refused = await call(handler, method, o.path);
        expect([method, refused.status, (await refused.json()).code]).toEqual([
          method,
          404,
          "not_found",
        ]);
      }
    }
  });

  const declared = (status: number) => {
    const res = op_of("get_readiness").responses?.[status] as {
      headers?: Record<string, { schema: Json }>;
    };
    return Object.fromEntries(
      Object.entries(res.headers ?? {}).map(([k, v]) => [
        k.toLowerCase(),
        v.schema,
      ])
    );
  };
  const expect_documented = (status: number, r: Response) => {
    expect(r.status).toBe(status);
    const sent = [...r.headers].filter(([k]) => k !== "content-type");
    const schemas = declared(status);
    expect(Object.keys(schemas).sort(), `${status}`).toEqual(
      sent.map(([k]) => k).sort()
    );
    for (const [k, v] of sent) {
      const value = /^\d+$/.test(v) ? Number(v) : v;
      expect(schema_errors(schemas[k], value, k), `${status}`).toEqual([]);
    }
  };
  const readiness_get = async (token?: string) => {
    const mod = await route_module("partner-api/routes/readiness");
    if (!mod.loader) throw new Error("readiness loader");
    return mod.loader({
      request: new Request("https://bg.test/api/partner/v1/readiness", {
        headers: token ? { authorization: `Bearer ${token}` } : {},
      }),
      params: {},
      context: {},
    });
  };

  test("a partner response declares exactly the headers its route sends, each value inside its schema", async () => {
    const { key } = await keyed_npo("headers");

    const ok = await readiness_get(key.key);
    expect_documented(200, ok);
    expect(await ok.json()).toHaveProperty("revision", 1);
    expect_documented(401, await readiness_get());
    // gate's charge answers with this constructor
    expect_documented(429, rate_limited(30));
  });

  test("the readiness response schema names every rail in each per-rail map", () => {
    const ok = op_of("get_readiness").responses?.["200"] as {
      content: Record<string, { schema: { $ref: string } }>;
    };
    const schema = ok.content["application/json"].schema;
    expect(schema).toEqual({ $ref: "#/components/schemas/PartnerReadiness" });
    const { properties, required } = doc.components.schemas.PartnerReadiness;
    for (const map of ["rails", "intervals", "fee_rules"] as const) {
      expect(properties[map].required, map).toEqual([...RAILS]);
      expect(Object.keys(properties[map].properties), map).toEqual([...RAILS]);
    }
    expect(required).toEqual(Object.keys(properties));
    expect(properties.rails).toMatchObject({
      properties: {
        card: { properties: { state: { enum: [...RAIL_STATES] } } },
      },
    });
  });

  test("error code enums are the codes the routes send", () => {
    const { ApiError, ConnectorProblem, PartnerProblem } =
      doc.components.schemas;
    expect(PartnerProblem.properties.code.enum).toEqual([
      ...PARTNER_PROBLEM_CODES,
    ]);
    expect(PartnerProblem.properties.error.properties.code.enum).toEqual([
      ...PARTNER_PROBLEM_CODES,
    ]);
    expect(ApiError.properties.error.properties.code.enum).toEqual(
      Object.keys(API_ERROR_STATUS)
    );
    expect(ConnectorProblem.properties.code.enum).toEqual([...PROBLEM_CODES]);
    expect(ConnectorProblem.properties.error.properties.code.enum).toEqual([
      ...PROBLEM_CODES,
    ]);
  });

  test("every response of every operation has a description", () => {
    for (const o of operations()) {
      for (const [status, res] of Object.entries(o.op.responses as Json)) {
        expect(
          (res as { description?: string }).description,
          `${o.op.operationId} ${status}`
        ).toBeTruthy();
      }
    }
  });

  test("create_payment documents every status its route sends, the provider answers with their headers", () => {
    const res = op_of("create_payment").responses as Record<
      string,
      { description: string; headers?: Record<string, unknown> }
    >;
    expect(Object.keys(res)).toEqual(
      [
        "200",
        "400",
        "401",
        "409",
        "410",
        "422",
        "429",
        "500",
        "502",
        "503",
      ].sort()
    );
    // a provider's refusal (502) is not retried; a busy one (503) is, after Retry-After
    expect(res["502"]!.description).toMatch(/refused/);
    // the 5-second release is Stripe's alone: PayPal and the DAF provider hold
    // the claim, as their order or grant may exist
    expect(res["503"]!.description).toMatch(/Stripe 5xx.*Retry-After: 5/);
    expect(res["503"]!.description).toMatch(/up to 120/);
    expect(res["503"]!.description).toMatch(/dropped the connection/);
    expect(res["502"]!.headers).not.toHaveProperty("Retry-After");
    expect(res["503"]!.description).toMatch(/Retry-After/);
    expect(res["503"]!.headers).toHaveProperty("Retry-After");
  });

  test("every operation documents a 4xx and a 5xx, unless its route refuses nothing", () => {
    for (const o of operations()) {
      const id = o.op.operationId;
      const classes = Object.keys(op_of(id).responses ?? {}).map((s) => s[0]);
      expect(classes, id).toContain("5");
      expect(classes.includes("4"), id).toBe(!REFUSES_NOTHING.includes(id));
    }
  });

  test("every error response carries its surface's error schema, built on the shared ErrorDetail", () => {
    const { schemas } = doc.components;
    expect(schemas.ApiError.properties.error.allOf).toEqual([
      { $ref: "#/components/schemas/ErrorDetail" },
    ]);
    expect(schemas.ConnectorProblem.properties.error.allOf).toEqual([
      { $ref: "#/components/schemas/ErrorDetail" },
    ]);
    expect(schemas.PartnerProblem.properties.error.allOf).toEqual([
      { $ref: "#/components/schemas/ErrorDetail" },
    ]);
    const error_schema: Record<string, [string, string]> = {
      public: ["application/json", "ApiError"],
      connector: ["application/problem+json", "ConnectorProblem"],
      partner: ["application/problem+json", "PartnerProblem"],
    };
    for (const o of operations()) {
      const [media, schema] = error_schema[surface_of(o)];
      for (const [status, res] of Object.entries(o.op.responses as Json)) {
        if (Number(status) < 400) continue;
        expect(
          (res as { content: Json }).content,
          `${o.op.operationId} ${status}`
        ).toEqual({
          [media]: { schema: { $ref: `#/components/schemas/${schema}` } },
        });
      }
    }
  });

  test("a public operation's 4xx are the api_error codes its route sends", () => {
    for (const o of of_surface("public")) {
      const source = source_of(route_file(o.route));
      const sent = [...source.matchAll(/api_error\(\s*"(\w+)"/g)]
        .map((m) => API_ERROR_STATUS[m[1] as keyof typeof API_ERROR_STATUS])
        .filter((s) => s < 500);
      const documented = Object.keys(o.op.responses as Json)
        .map(Number)
        .filter((s) => s >= 400 && s < 500);
      expect(documented, o.route).toEqual(
        [...new Set(sent)].sort((a, b) => a - b)
      );
      // public_api_route answers any throw with the documented 500
      expect(source, o.route).toMatch(
        /export const loader = public_api_route\(/
      );
    }
  });

  test("a connector operation's handler answers a throw with its documented 500", () => {
    for (const o of operations()) {
      if (!o.route.startsWith("connector.v1.")) continue;
      const source = source_of(route_file(o.route));
      const handler = o.method === "get" ? "loader" : "action";
      expect(source, `${o.method} ${o.route}`).toMatch(
        new RegExp(`export const ${handler} = connector_route\\(`)
      );
    }
  });

  test("a partner route that throws answers the documented 500 and reports it", async () => {
    const { key } = await keyed_npo("throws");
    // a live key whose tenant row is gone: readiness throws
    await test_db.current!.db.delete(partner_tenants);

    const res = await readiness_get(key.key);

    expect_documented(500, res);
    expect(await res.json()).toMatchObject({
      code: "provider_error",
      status: 500,
    });
    expect(report_error).toHaveBeenCalledOnce();
  });

  test("the webhook endpoint schemas carry the states and results the tables allow", () => {
    const { PartnerWebhookEndpoint, PartnerWebhookDelivery } =
      doc.components.schemas;
    expect(PartnerWebhookEndpoint.properties.state.enum).toEqual([
      ...WEBHOOK_STATES,
    ]);
    expect(PartnerWebhookDelivery.properties.result.enum).toEqual([
      ...WEBHOOK_RESULTS,
    ]);
    const ids = operations()
      .filter((o) => o.route.startsWith("partner-api/routes/webhook-endpoints"))
      .map((o) => `${o.method} ${o.path.replace("/api/partner/v1", "")}`)
      .sort();
    expect(ids).toEqual(
      [
        "get /webhook-endpoints",
        "post /webhook-endpoints",
        "get /webhook-endpoints/{id}",
        "patch /webhook-endpoints/{id}",
        "delete /webhook-endpoints/{id}",
        "post /webhook-endpoints/{id}/test",
        "post /webhook-endpoints/{id}/rotate-secret",
        "get /webhook-endpoints/{id}/deliveries",
        "post /webhook-endpoints/{id}/deliveries/{event_id}/resend",
      ].sort()
    );
  });

  test("no schema uses 3.0's nullable: 3.1 ignores it", () => {
    const nullable: string[] = [];
    const walk = (node: unknown, at: string) => {
      if (!node || typeof node !== "object") return;
      for (const [k, v] of Object.entries(node)) {
        if (k === "nullable") nullable.push(at);
        walk(v, `${at}/${k}`);
      }
    };
    walk(doc, "#");
    expect(nullable).toEqual([]);
  });

  test("put_members' body is the JSON Schema of the body its route parses", () => {
    // wire_schema throws on to_lower_case; a transform narrows no input
    const { $schema, ...parsed } = toJsonSchema(MembersBody, {
      target: "draft-2020-12",
      typeMode: "input",
      errorMode: "throw",
      ignoreActions: ["trim", "to_lower_case"],
    });
    expect(
      op_of("put_members").requestBody?.content["application/json"].schema
    ).toEqual(parsed);
  });

  test("put_dashboard_allocation's body is the JSON Schema of the body its route parses, less the page's range", () => {
    const { properties, ...published } = op_of("put_dashboard_allocation")
      .requestBody!.content["application/json"].schema as {
      properties: Record<string, Record<string, unknown>>;
    };
    // 0 to 100 is the page's rule and its 422, so the parsed body omits it
    const shape = Object.fromEntries(
      Object.entries(properties).map(
        ([k, { minimum, maximum, description, ...p }]) => [k, p]
      )
    );
    expect({ ...published, properties: shape }).toEqual(
      wire_schema(AllocationBody)
    );
  });

  test("every $ref resolves inside the document", () => {
    const refs: string[] = [];
    const walk = (node: unknown) => {
      if (Array.isArray(node)) node.forEach(walk);
      else if (node && typeof node === "object") {
        for (const [k, v] of Object.entries(node)) {
          if (k === "$ref" && typeof v === "string") refs.push(v);
          else walk(v);
        }
      }
    };
    walk(doc);
    expect(refs.length).toBeGreaterThan(0);
    for (const r of new Set(refs)) {
      expect(r, r).toMatch(/^#\//);
      const target = r
        .slice(2)
        .split("/")
        .reduce<unknown>(
          (at, seg) => (at as Record<string, unknown> | undefined)?.[seg],
          doc
        );
      expect(target, r).toBeDefined();
    }
  });
});

/** the subset of JSON Schema the published bodies use. an object key the
 * schema doesn't declare is a failure here (a body field it omits is the
 * drift) unless the schema gives `additionalProperties` a schema: the open
 * per-method maps, whose unknown keys are checked against it */
const schema_errors = (schema: Json, value: unknown, at = "$"): string[] => {
  const s = schema as {
    type?: string | string[];
    enum?: unknown[];
    required?: string[];
    properties?: Record<string, Json>;
    items?: Json;
    minimum?: number;
    maximum?: number;
    pattern?: string;
    format?: string;
    additionalProperties?: Json | boolean;
  };
  const kind = (v: unknown) =>
    v === null
      ? "null"
      : Array.isArray(v)
        ? "array"
        : Number.isInteger(v)
          ? "integer"
          : typeof v;
  const k = kind(value);
  // 3.1 spells a nullable field as a type list
  const types = s.type === undefined ? [] : [s.type].flat();
  if (
    types.length > 0 &&
    !types.includes(k) &&
    !(types.includes("number") && k === "integer")
  )
    return [`${at}: expected ${types.join(",")}, got ${k}`];
  const errs: string[] = [];
  if (s.enum && !s.enum.includes(value))
    errs.push(`${at}: ${JSON.stringify(value)} not in enum`);
  if (typeof value === "number") {
    if (s.minimum !== undefined && value < s.minimum) errs.push(`${at}: < min`);
    if (s.maximum !== undefined && value > s.maximum) errs.push(`${at}: > max`);
  }
  if (typeof value === "string") {
    if (s.pattern && !new RegExp(s.pattern).test(value))
      errs.push(`${at}: ${value} fails pattern`);
    if (s.format === "uri" && !URL.canParse(value))
      errs.push(`${at}: ${value} is not a uri`);
  }
  if (Array.isArray(value) && s.items) {
    for (const [i, x] of value.entries())
      errs.push(...schema_errors(s.items, x, `${at}[${i}]`));
  }
  if (k === "object") {
    const obj = value as Record<string, unknown>;
    const props = s.properties ?? {};
    for (const key of s.required ?? [])
      if (!(key in obj)) errs.push(`${at}.${key}: missing`);
    for (const [key, v] of Object.entries(obj)) {
      if (key in props) {
        errs.push(...schema_errors(props[key], v, `${at}.${key}`));
      } else if (typeof s.additionalProperties === "object") {
        errs.push(...schema_errors(s.additionalProperties, v, `${at}.${key}`));
      } else {
        errs.push(`${at}.${key}: not in schema`);
      }
    }
  }
  return errs;
};

describe("hello body against the published schema", () => {
  test("a real body validates, a hosted site's actions included", async () => {
    const { loader } = await route_module("connector.v1.hello");
    const res = await call(loader!, "get", "/connector/v1/hello");
    const body = await res.json();
    const ok = op_of("hello").responses?.["200"] as {
      content: Record<string, { schema: Json }>;
    };

    expect(res.status).toBe(200);
    expect(body.actions).toContain("record_donation");
    expect(schema_errors(ok.content["application/json"].schema, body)).toEqual(
      []
    );
  });
});

describe("wallet host rows against the published schema", () => {
  test("a put's answer and readiness' wallet_hosts validate, and an unknown wallet status is refused", async () => {
    const { put_wallet_hosts } = await import("$/partner/wallet-hosts");
    const { db } = test_db.current!;
    const staff = (await seed_user(db, "wallet-schema@test.com"))!;
    const npo = (await seed_npo(db, { registration_number: "EIN-WSCHEMA" }))!;
    await mint_key(as_db(db), { npo_id: npo.id, minted_by: staff.id });
    const put = await put_wallet_hosts(as_db(db), npo.id, ["shop.example.org"]);
    if (!put.ok) throw new Error("put refused");

    const schema = doc.components.schemas.PartnerWalletHosts as Json;
    expect(put.rows).toHaveLength(1);
    expect(schema_errors(schema, { hosts: put.rows })).toEqual([]);
    const body = await readiness(as_db(db), npo.id);
    expect(body.wallet_hosts).toEqual(put.rows);
    expect(
      schema_errors(doc.components.schemas.PartnerReadiness as Json, body)
    ).toEqual([]);
    expect(
      schema_errors(schema, {
        hosts: [{ ...put.rows[0], status: "pending" }],
      })
    ).toEqual(['$.hosts[0].status: "pending" not in enum']);
  });
});

describe("a pledge's answer against the published schema", () => {
  test("a check's transfer, its memo included, is what the docs say", async () => {
    const { key } = await keyed_npo("check-pledge");
    const { action } = await route_module("partner-api/routes/payments");
    const res = await action!({
      request: new Request("https://bg.test/api/partner/v1/payments", {
        method: "POST",
        headers: {
          authorization: `Bearer ${key.key}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          gift_id: "gift-check",
          method: "check",
          currency: "USD",
          amount: {
            gift: 25_000,
            gift_fee_cover: 0,
            contribution: 0,
            contribution_fee_cover: 0,
          },
          contribution_offered: false,
          deployment_origin: "https://giving.example.org",
          donor: { email: "dee@example.org", first_name: "D", last_name: "R" },
          form: { id: "form-1", name: "Give" },
        }),
      }),
      params: {},
      context: {},
    });
    const ok = op_of("create_payment").responses?.["200"] as {
      content: Record<string, { schema: Json }>;
    };
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.transfer).toHaveProperty("memo");
    expect(schema_errors(ok.content["application/json"].schema, body)).toEqual(
      []
    );
  });
});

describe("assistant connections body against the published schema", () => {
  test("a real body validates, with and without an app and a last use", async () => {
    const { db } = test_db.current!;
    const person = (await seed_user(db, "assistant-schema@test.com"))!;
    const npo = (await seed_npo(db, { registration_number: "EIN-ASCHEMA" }))!;
    await seed_hosted_member(db, npo.id);
    const row = (
      c: string,
      app: string | null,
      last_used_at: string | null
    ) => ({
      id: crypto.randomUUID(),
      npo_id: npo.id,
      key_hash: c.repeat(64),
      prefix: "bgc_abcd",
      last4: "wxyz",
      app,
      allowed_by: person.id,
      last_used_at,
    });
    await db
      .insert(connector_keys)
      .values([
        row("a", "claude", "2026-12-01T08:00:00.000Z"),
        row("b", null, null),
      ]);

    const mod = await route_module("partner-api/routes/assistant-connections");
    const res = await mod.loader!(site_get(npo.id, "/assistant-connections"));
    const body = await res.json();

    expect(body.connections).toHaveLength(2);
    expect(
      schema_errors(
        doc.components.schemas.PartnerAssistantConnections as Json,
        body
      )
    ).toEqual([]);
  });
});

describe("readiness body against the published schema", () => {
  let bodies = 0;
  const real_body = async () => {
    const { db } = test_db.current!;
    bodies += 1;
    const staff = (await seed_user(db, `body-${bodies}@test.com`))!;
    const npo = (await seed_npo(db, {
      donate_methods: null,
      registration_number: `EIN-B${bodies}`,
    }))!;
    await mint_key(as_db(db), { npo_id: npo.id, minted_by: staff.id });
    return readiness(as_db(db), npo.id);
  };

  test("a real body validates, and the validator refuses an added, missing or out-of-enum field", async () => {
    const schema = doc.components.schemas.PartnerReadiness as Json;
    const body = await real_body();
    expect(body.coins.length).toBeGreaterThan(0);
    expect(body.clients.length).toBeGreaterThan(0);

    expect(schema_errors(schema, body)).toEqual([]);

    // proves each failure mode of the check is live
    expect(schema_errors(schema, { ...body, added: 1 })).toEqual([
      "$.added: not in schema",
    ]);
    const { revision: _, ...renamed } = body;
    expect(schema_errors(schema, { ...renamed, rev: 1 })).toEqual([
      "$.revision: missing",
      "$.rev: not in schema",
    ]);
    expect(
      schema_errors(schema, {
        ...body,
        rails: { ...body.rails, card: { state: "paused", offered: false } },
      })
    ).toEqual(['$.rails.card.state: "paused" not in enum']);
  });

  test("the event a real body writes validates against the event's own schema", async () => {
    const { revision } = await real_body();
    const { db } = test_db.current!;
    const [row] = await db
      .select({ data: partner_events.data })
      .from(partner_events)
      .innerJoin(npos, eq(npos.id, partner_events.npo_id))
      .where(eq(npos.registration_number, `EIN-B${bodies}`));

    expect(row!.data).toMatchObject({ revision });
    expect(
      schema_errors(
        doc.components.schemas.PartnerAvailability as Json,
        row!.data
      )
    ).toEqual([]);
  });

  test("the per-method maps are open, with every named method required, and the description says unknown keys and values are ignored", () => {
    const schema = doc.components.schemas.PartnerReadiness as unknown as {
      description: string;
      properties: Record<
        string,
        {
          additionalProperties: Json;
          required: string[];
          properties: Record<string, Json>;
        }
      >;
    };
    for (const map of ["rails", "intervals", "fee_rules"]) {
      const m = schema.properties[map];
      expect(m.required, map).toEqual([...RAILS]);
      expect(Object.keys(m.properties), map).toEqual([...RAILS]);
      // an unknown key carries the same shape as a known one
      expect(m.additionalProperties, map).toEqual(m.properties.card);
    }
    expect(schema.description).toMatch(
      /ignore a key or value you don't recognize/
    );
    expect(schema.description).toMatch(/unknown state as not offered/);
    expect(schema.description).toMatch(/\.offered` alone/);
  });

  test("a body with a method the schema doesn't name validates in each map, and an unknown method of the wrong shape does not", async () => {
    const schema = doc.components.schemas.PartnerReadiness as Json;
    const body = await real_body();
    const grown = {
      ...body,
      rails: { ...body.rails, wire: { state: "active", offered: true } },
      intervals: { ...body.intervals, wire: ["monthly"] },
      fee_rules: {
        ...body.fee_rules,
        wire: { percent: 0.01, fixed_minor: 25 },
      },
    };

    expect(schema_errors(schema, grown)).toEqual([]);

    // the open map still holds an unknown key to the shape of a known one,
    // so the pass above is the schema's doing and not a validator that skips it
    expect(
      schema_errors(schema, {
        ...body,
        fee_rules: { ...body.fee_rules, wire: { percent: "1%" } },
      })
    ).toEqual([
      "$.fee_rules.wire.fixed_minor: missing",
      "$.fee_rules.wire.percent: expected number, got string",
    ]);
    expect(
      schema_errors(schema, {
        ...body,
        rails: { ...body.rails, wire: { state: "active" } },
      })
    ).toEqual(["$.rails.wire.offered: missing"]);
    expect(
      schema_errors(schema, {
        ...body,
        intervals: { ...body.intervals, wire: "monthly" },
      })
    ).toEqual(["$.intervals.wire: expected array, got string"]);
  });

  test("a rail's states include pending, and the amounts are integer USD cents", async () => {
    const schema = doc.components.schemas.PartnerReadiness as unknown as {
      properties: {
        currencies: Json;
        rails: { properties: { card: { properties: { state: Json } } } };
        fee_rules: {
          properties: { card: { properties: Record<string, Json> } };
        };
      };
    };
    expect(
      schema.properties.rails.properties.card.properties.state.enum
    ).toEqual(["active", "pending", "inactive", "unrequested"]);
    const fee = schema.properties.fee_rules.properties.card.properties;
    for (const key of ["fixed_minor", "cap_minor", "round_up_minor"]) {
      expect(fee[key], key).toMatchObject({ type: "integer", minimum: 0 });
    }
    const body = await real_body();
    expect(body.currencies).toEqual(["USD"]);
    for (const rule of Object.values(body.fee_rules)) {
      for (const key of [
        "fixed_minor",
        "cap_minor",
        "round_up_minor",
      ] as const) {
        const v = rule[key];
        if (v !== undefined) expect(Number.isInteger(v), key).toBe(true);
      }
    }
  });
});

describe("fee_rules against the checkout's fee", () => {
  let rules_seeded: Awaited<ReturnType<typeof readiness>>["fee_rules"];
  const rule_of = async () => {
    if (rules_seeded) return rules_seeded;
    const { db } = test_db.current!;
    const staff = (await seed_user(db, "fees@test.com"))!;
    const npo = (await seed_npo(db, { registration_number: "EIN-FEES" }))!;
    await mint_key(as_db(db), { npo_id: npo.id, minted_by: staff.id });
    rules_seeded = (await readiness(as_db(db), npo.id)).fee_rules;
    return rules_seeded;
  };

  /** the formula as `fee_rules`' description states it, in minor units */
  const documented_fee = (
    r: { percent: number; fixed_minor: number; cap_minor?: number },
    base_minor: number
  ) =>
    Math.min(
      (base_minor * r.percent + r.fixed_minor) / (1 - r.percent),
      r.cap_minor ?? Number.POSITIVE_INFINITY
    );

  /** what checkout adds to the gift of `usd` for a donor covering fees, in
   * cents, through the function each rail's checkout calls */
  const checkout_fee = (rail: string, usd: number) => {
    const none = {
      amount: usd,
      tip_format: "none",
      tip: "",
      cover_processing_fee: true,
    } as const;
    if (rail === "paypal" || rail === "venmo") {
      const { rate, flat } = fee_terms.paypal;
      return Math.round(+rd(min_fee_allowance(usd, rate, flat), 2) * 100);
    }
    if (rail === "crypto") {
      return min_fee_allowance(usd, fee_terms.crypto.rate) * 100;
    }
    // a pledge's checkout has no fee to cover
    if (["stock", "ira_qcd", "check"].includes(rail)) return 0;
    const terms = {
      card: fee_terms.stripe,
      apple_pay: fee_terms.stripe,
      google_pay: fee_terms.stripe,
      ach: fee_terms.stripe_bank,
      daf: fee_terms.daf,
    }[rail];
    if (!terms) throw new Error(`no checkout fee for ${rail}`);
    const amounts = donation_amounts(none, 2, terms);
    // a daf grants whole dollars, as its checkout does
    return (
      (rail === "daf" ? whole_dollar_amounts(amounts) : amounts).fee_allowance *
      100
    );
  };

  /** the published rule: the total (gift + fee) rounds up to a multiple of
   * round_up_minor and the difference lands on the fee */
  const rounded_fee = (
    formula: number,
    base_minor: number,
    round_up_minor: number
  ) =>
    Math.ceil((base_minor + formula - 1e-9) / round_up_minor) * round_up_minor -
    base_minor;

  test("each published rule's formula is the fee checkout adds, rounded as the rule says", async () => {
    const rules = await rule_of();
    for (const [rail, rule] of Object.entries(rules)) {
      // 1000 USD reaches ach's cap
      for (const usd of [10, 100, 1000]) {
        const formula = documented_fee(rule, usd * 100);
        const expected =
          rule.round_up_minor === undefined
            ? Math.floor(formula)
            : rounded_fee(formula, usd * 100, rule.round_up_minor);
        const sent = checkout_fee(rail, usd);
        // crypto doesn't round
        if (rail === "crypto")
          expect(sent, `${rail} ${usd}`).toBeCloseTo(formula);
        else expect(sent, `${rail} ${usd}`).toBe(expected);
      }
    }
    expect(rules.ach.cap_minor).toBe(500);
    expect(documented_fee(rules.ach, 100_000)).toBe(500);
  });

  test("the rule's rounding fields: cents on stripe's rails, whole dollars on daf, none on the others", async () => {
    const rules = await rule_of();
    // the daf's 100 is tied to checkout's whole_dollar_amounts by the formula
    // test above and the worked gifts below
    expect(
      Object.fromEntries(
        Object.entries(rules).map(([k, r]) => [k, r.round_up_minor])
      )
    ).toEqual({
      card: 1,
      ach: 1,
      apple_pay: 1,
      google_pay: 1,
      paypal: undefined,
      venmo: undefined,
      daf: 100,
      crypto: undefined,
      stock: undefined,
      ira_qcd: undefined,
      check: undefined,
    });
  });

  test("a daf gift's fee lands the total on a whole dollar, as the published rule of 100 says", async () => {
    const { daf } = await rule_of();
    expect(daf.round_up_minor).toBe(100);
    // whole-dollar gifts (daf takes no other), totals worked by hand at the
    // daf's 0.029: 100 + 2.99 up to 103.00, 10 + 0.30 up to 11.00,
    // 250 + 7.47 up to 258.00, 1000 + 29.87 up to 1030.00
    expect(checkout_fee("daf", 100)).toBe(300);
    expect(checkout_fee("daf", 10)).toBe(100);
    expect(checkout_fee("daf", 250)).toBe(800);
    expect(checkout_fee("daf", 1000)).toBe(3000);
    // the rule holds for gifts the worked examples don't spell out: the total
    // is a whole dollar, at or above gift + formula and less than a dollar over
    for (const usd of [1, 7, 33, 250, 999]) {
      const gift_minor = Math.round(usd * 100);
      const total = gift_minor + checkout_fee("daf", usd);
      const unrounded = gift_minor + documented_fee(daf, gift_minor);
      expect(total % 100, `${usd} whole dollar`).toBe(0);
      expect(total, `${usd} not below gift + fee`).toBeGreaterThanOrEqual(
        unrounded - 1e-6
      );
      expect(total, `${usd} under a dollar over`).toBeLessThan(unrounded + 100);
    }
  });

  test("the example in the description: 0.029 and 30 on a 10000-cent gift is 329.6, 330 rounded up and 329 truncated", () => {
    const rule = { percent: 0.029, fixed_minor: 30 };
    expect(documented_fee(rule, 10_000)).toBeCloseTo(329.6, 1);
    const terms = { rate: 0.029, flat: 0.3 };
    expect(
      donation_amounts(
        {
          amount: 100,
          tip_format: "none",
          tip: "",
          cover_processing_fee: true,
        },
        2,
        terms
      ).fee_allowance * 100
    ).toBe(330);
    expect(Math.round(+rd(min_fee_allowance(100, 0.029, 0.3), 2) * 100)).toBe(
      329
    );
    const { description } =
      doc.components.schemas.PartnerReadiness.properties.fee_rules.properties
        .card;
    expect(description).toContain("(290 + 30) / 0.971 ≈ 329.6");
    expect(description).toContain(
      "330 with round_up_minor 1, or 329 when truncated"
    );
  });
});

describe("wire_schema", () => {
  test("keeps both patterns of a two-regex string", () => {
    const [, segment] = (wire_schema(npo_ref) as { anyOf: object[] }).anyOf;
    expect(segment).toMatchObject({
      type: "string",
      pattern: "^(?!^\\d+$)",
      allOf: [{ pattern: "^[a-zA-Z0-9-._~]+$" }],
    });
  });
});

describe("the partner event push", () => {
  type Schema = Json & { $ref?: string };
  const resolve = (s: Schema): Json =>
    s.$ref
      ? (doc.components.schemas as Record<string, Json>)[
          s.$ref.replace("#/components/schemas/", "")
        ]
      : s;
  const webhook = (type: string) =>
    (
      doc.webhooks as Record<
        string,
        {
          post: {
            parameters: { name: string; in: string; required: boolean }[];
            requestBody: {
              content: Record<
                string,
                {
                  schema: {
                    required: string[];
                    properties: Record<string, Schema>;
                  };
                }
              >;
            };
            responses: Record<string, unknown>;
          };
        }
      >
    )[type]?.post;
  const data_schema = (type: string) =>
    resolve(
      webhook(type)!.requestBody.content["application/json"].schema.properties
        .data
    );

  test("every event type is a webhook posting the signed envelope", () => {
    expect(Object.keys(doc.webhooks).sort()).toEqual([...EVENT_TYPES].sort());
    for (const type of EVENT_TYPES) {
      const post = webhook(type)!;
      expect(
        post.parameters.map((p) => [p.name, p.in, p.required]),
        type
      ).toEqual([
        ["webhook-id", "header", true],
        ["webhook-timestamp", "header", true],
        ["webhook-signature", "header", true],
      ]);
      const body = post.requestBody.content["application/json"].schema;
      expect(body.required, type).toEqual([
        "id",
        "seq",
        "type",
        "created_at",
        "data",
      ]);
      expect(body.properties.type, type).toMatchObject({ const: type });
      expect(Object.keys(post.responses), type).toEqual(["204", "default"]);
    }
  });

  test("availability.changed carries the readiness body without the currencies' terms", () => {
    expect(
      webhook("availability.changed")!.requestBody.content["application/json"]
        .schema.properties.data
    ).toEqual({
      $ref: "#/components/schemas/PartnerAvailability",
    });
  });

  test("a reversal event carries the reversal GET answers, and a payment event the payment", () => {
    const reversal = op_of("get_reversal").responses?.["200"] as {
      content: Record<string, { schema: Json }>;
    };
    for (const type of [
      "payment.refunded",
      "payment.refund_failed",
      "payment.disputed",
      "payment.dispute_closed",
    ]) {
      expect(
        webhook(type)!.requestBody.content["application/json"].schema.properties
          .data,
        type
      ).toEqual(reversal.content["application/json"].schema);
    }
    for (const type of [
      "payment.settled",
      "payment.failed",
      "payment.expired",
    ]) {
      const data = data_schema(type) as {
        properties: Record<string, unknown>;
      };
      expect(Object.keys(data.properties), type).toContain("reason");
      expect(Object.keys(data.properties), type).toContain("gift_id");
    }
  });

  test("a real payout event's data validates against its webhook's schema", async () => {
    const { db } = test_db.current!;
    const { npo } = await keyed_npo("payout-push");
    await emit_payout_settled(as_db(db), {
      npo_id: npo.id,
      payout_id: "po_1",
      amount_usd: 12.5,
      settled_at: "2026-11-01T00:00:00.000Z",
      sources: [],
    });
    await emit_payout_returned(as_db(db), {
      npo_id: npo.id,
      payout_id: "po_1",
      return_id: "ret_1",
      amount_usd: 2,
      returned_at: "2026-11-02T00:00:00.000Z",
    });
    const rows = await db.select().from(partner_events);
    for (const type of ["payout.settled", "payout.returned"]) {
      const row = rows.find((r) => r.npo_id === npo.id && r.type === type);
      expect(row, type).toBeDefined();
      expect(schema_errors(data_schema(type), row!.data), type).toEqual([]);
    }
  });

  test("a payout.settled that states what was sent to the bank and the fee validates against its webhook's schema", async () => {
    const { db } = test_db.current!;
    const { npo } = await keyed_npo("payout-figures");
    await db.insert(settlements).values({
      id: "po_figures",
      npo_id: npo.id,
      date: "2026-11-01T00:00:00.000Z",
      amount: 100,
      sources: [],
      status: "outgoing_payment_sent",
      arrived_minor: 9142,
      arrived_currency: "EUR",
      fee_minor: 113,
    });
    await emit_payout_settled(as_db(db), {
      npo_id: npo.id,
      payout_id: "po_figures",
      amount_usd: 100,
      settled_at: "2026-11-01T00:00:00.000Z",
      sources: [],
    });
    const row = (await db.select().from(partner_events)).find(
      (r) => r.npo_id === npo.id
    );
    expect(row!.data).toMatchObject({
      arrived_amount: 9142,
      arrived_currency: "EUR",
      fee: 113,
    });
    expect(schema_errors(data_schema("payout.settled"), row!.data)).toEqual([]);
  });

  test("a real payment.updated event's data validates against its webhook's schema, pooled and routed", async () => {
    const { db } = test_db.current!;
    const { npo } = await keyed_npo("payment-updated");
    const shares = {
      "don-updated-pooled": { net: 0, alloc: { cash: 60, liq: 30, lock: 10 } },
      "don-updated-routed": {
        net: 94.9875,
        alloc: { cash: 100, liq: 0, lock: 0 },
        stripe_routed_to: "acct_1",
        stripe_transfer_id: "tr_1",
        fee_base: 1.5,
        fee_fsa: 0,
        fee_processing: 3.2,
        fee_allowance: 3.5,
      },
    };
    for (const [id, share] of Object.entries(shares)) {
      await db.insert(donations).values({
        id,
        upusd: 1,
        status: "settled",
        amount_base: 100,
        amount_tip: 0,
        amount_fee_allowance: 0,
        currency: "USD",
        frequency: "one-time",
        source: "bg-marketplace",
        via: "stripe:card",
      });
      await seed_partner(db, { npo_id: npo.id, donation_id: id });
      await db.insert(dists).values({
        id: `dist-${id}`,
        donation_id: id,
        status: "settled",
        date_created: new Date().toISOString(),
        to_id: npo.id,
        amount_denom: "USD",
        ...share,
      });
      await emit_payment_updated(as_db(db), {
        donation_id: id,
        npo_id: npo.id,
        change: "distributed",
      });
    }

    const now = new Date().toISOString();
    const past_window = new Date(
      Date.now() - 25 * 60 * 60 * 1000
    ).toISOString();
    const not_sent_id = "don-updated-not-sent";
    await db.insert(donations).values({
      id: not_sent_id,
      upusd: 1,
      status: "settled",
      amount_base: 100,
      amount_tip: 0,
      amount_fee_allowance: 0,
      currency: "USD",
      frequency: "one-time",
      source: "bg-marketplace",
      via: "stripe:card",
    });
    await seed_partner(db, { npo_id: npo.id, donation_id: not_sent_id });
    await db.insert(dists).values({
      id: `dist-${not_sent_id}`,
      donation_id: not_sent_id,
      status: "settled",
      date_created: past_window,
      to_id: npo.id,
      amount_denom: "USD",
      net: 94.9875,
      stripe_routed_to: "acct_1",
      stripe_transfer_id: null,
    });
    await emit_payment_updated(as_db(db), {
      donation_id: not_sent_id,
      npo_id: npo.id,
      change: "not_sent",
    });

    const repaid_id = "don-updated-repaid";
    await db.insert(donations).values({
      id: repaid_id,
      upusd: 1,
      status: "refunded",
      amount_base: 100,
      amount_tip: 0,
      amount_fee_allowance: 0,
      currency: "USD",
      frequency: "one-time",
      source: "bg-marketplace",
      via: "stripe:card",
    });
    await db.insert(donation_settlements).values({
      donation_id: repaid_id,
      sttl_id: `sttl-${repaid_id}`,
      date: now,
      currency: "USD",
      net: 96.8,
      fee: 3.2,
    });
    await seed_partner(db, { npo_id: npo.id, donation_id: repaid_id });
    await db.insert(dists).values({
      id: `dist-${repaid_id}`,
      donation_id: repaid_id,
      status: "refunded",
      date_created: now,
      to_id: npo.id,
      amount_denom: "USD",
      net: 94.9875,
      stripe_routed_to: "acct_1",
      stripe_transfer_id: "tr_2",
    });
    await db.insert(owed_amounts).values({
      donation_id: repaid_id,
      npo_id: npo.id,
      source: "refund",
      source_ref: `re_${repaid_id}`,
      recorded_at: now,
      received_usd: 94.9875,
      recovered_usd: 94.9875,
      recovered_at: now,
    });
    await emit_payment_updated(as_db(db), {
      donation_id: repaid_id,
      npo_id: npo.id,
      change: "repaid",
    });

    const rows = await db
      .select()
      .from(partner_events)
      .where(eq(partner_events.npo_id, npo.id));
    expect(rows).toHaveLength(4);
    expect(rows.map((r) => r.data)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          net_usd: "0",
          allocation: { grants_pct: 60, savings_pct: 30, investments_pct: 10 },
          stripe_payout: null,
        }),
        expect.objectContaining({
          net_usd: "94.9875",
          fees_usd: {
            base: "1.5",
            fiscal_sponsorship: "0",
            processing: "3.2",
            processing_covered_by_donor: true,
          },
          allocation: null,
          stripe_payout: "paid",
        }),
        expect.objectContaining({
          id: not_sent_id,
          allocation: null,
          stripe_payout: "not_sent",
        }),
        expect.objectContaining({
          id: repaid_id,
          status: "refunded",
          allocation: null,
          stripe_payout: "repaid",
        }),
      ])
    );
    for (const row of rows) {
      expect(row.type).toBe("payment.updated");
      expect(schema_errors(data_schema(row.type), row.data)).toEqual([]);
    }
  });

  test("a real payment and reversal event's data validates against its webhook's schema", async () => {
    const { db } = test_db.current!;
    const { npo } = await keyed_npo("payment-push");
    const pay_ids = { settled: "don-push-1", failed: "don-push-2" };
    for (const [status, id] of Object.entries(pay_ids)) {
      await db.insert(donations).values({
        id,
        upusd: 1,
        status: status as "settled" | "failed",
        amount_base: 100,
        amount_tip: 0,
        amount_fee_allowance: 0,
        currency: "USD",
        frequency: "one-time",
        source: "bg-marketplace",
        via: "stripe:card",
      });
      await seed_partner(db, { npo_id: npo.id, donation_id: id });
    }
    const emitted: [string, () => Promise<unknown>][] = [
      [
        "payment.settled",
        () =>
          emit_payment_event(as_db(db), {
            donation_id: pay_ids.settled,
            type: "payment.settled",
          }),
      ],
      [
        "payment.failed",
        () =>
          emit_payment_event(as_db(db), {
            donation_id: pay_ids.failed,
            type: "payment.failed",
            reason: "card_declined",
          }),
      ],
      [
        "payment.expired",
        () =>
          emit_payment_event(as_db(db), {
            donation_id: pay_ids.failed,
            type: "payment.expired",
          }),
      ],
      [
        "payment.refunded",
        () =>
          emit_reversal_event(as_db(db), {
            donation_id: pay_ids.settled,
            type: "payment.refunded",
            kind: "refund",
            ref: "re_push",
            share: 0.25,
            reason: "requested_by_customer",
          }),
      ],
      [
        "payment.refund_failed",
        () =>
          emit_reversal_event(as_db(db), {
            donation_id: pay_ids.settled,
            type: "payment.refund_failed",
            kind: "refund_failed",
            ref: "re_push",
            dedupe: "payment.refund_failed:re_push",
          }),
      ],
      [
        "payment.disputed",
        () =>
          emit_reversal_event(as_db(db), {
            donation_id: pay_ids.settled,
            type: "payment.disputed",
            kind: "dispute_opened",
            ref: "dp_push",
            occurred_at: "2026-11-03T00:00:00.000Z",
            respond_by: "2026-11-20T00:00:00.000Z",
          }),
      ],
      [
        "payment.dispute_closed",
        () =>
          emit_reversal_event(as_db(db), {
            donation_id: pay_ids.settled,
            type: "payment.dispute_closed",
            kind: "dispute_won",
            ref: "dp_push",
          }),
      ],
    ];
    for (const [, emit] of emitted) await emit();

    const rows = await db
      .select()
      .from(partner_events)
      .where(eq(partner_events.npo_id, npo.id));
    for (const [type] of emitted) {
      const row = rows.find((r) => r.type === type);
      expect(row, type).toBeDefined();
      expect(schema_errors(data_schema(type), row!.data), type).toEqual([]);
    }

    // the schema holds a reversal to the fields a site keys on
    const refund = rows.find((r) => r.type === "payment.refunded")!.data;
    for (const field of ["payment_id", "occurred_at"]) {
      const { [field]: _, ...without } = refund;
      expect(
        schema_errors(data_schema("payment.refunded"), without),
        field
      ).toEqual([`$.${field}: missing`]);
    }
  });

  test("event types and reversal kinds are open: listed in the description, never an enum", () => {
    const events = op_of("list_events").responses?.["200"] as {
      content: Record<
        string,
        {
          schema: {
            properties: {
              events: { items: { properties: { type: Json } } };
            };
          };
        }
      >;
    };
    const type =
      events.content["application/json"].schema.properties.events.items
        .properties.type;
    expect(type).not.toHaveProperty("enum");
    for (const t of EVENT_TYPES) expect(type.description).toContain(`\`${t}\``);

    const reversal = op_of("get_reversal").responses?.["200"] as {
      content: Record<string, { schema: Schema }>;
    };
    const kind = (
      resolve(reversal.content["application/json"].schema) as {
        properties: { kind: Json };
      }
    ).properties.kind;
    expect(kind).not.toHaveProperty("enum");
    for (const k of [
      "refund",
      "refund_failed",
      "dispute_opened",
      "dispute_won",
      "dispute_lost",
      "nothing_moved",
    ]) {
      expect(kind.description).toContain(`\`${k}\``);
    }
  });

  test("the 410 names both ways a cursor expires", () => {
    const op = op_of("list_events") as { description: string };
    expect(op.description).toContain("past the newest event");
    const gone = op_of("list_events").responses?.["410"] as {
      description: string;
    };
    expect(gone.description).toContain("past the newest event");
  });
});

describe("balance body against the published schema", () => {
  const balance_body = async (
    tag: string,
    npo_over: Parameters<typeof seed_npo>[1]
  ) => {
    const { db } = test_db.current!;
    const staff = (await seed_user(db, `${tag}@test.com`))!;
    const npo = (await seed_npo(db, {
      registration_number: `EIN-${tag}`,
      ...npo_over,
    }))!;
    const key = await mint_key(as_db(db), {
      npo_id: npo.id,
      minted_by: staff.id,
    });
    // the grants run pays from pending payout rows: one of the npo's cash
    if (npo_over?.cash) {
      await db.insert(payouts).values({
        id: `pend-${tag}`,
        source_id: `dist-${tag}`,
        npo_id: npo.id,
        source: "donation",
        date: "2026-11-01T00:00:00.000Z",
        amount: npo_over.cash,
        type: "pending",
      });
    }
    const mod = await route_module("partner-api/routes/balance");
    if (!mod.loader) throw new Error("balance loader");
    const res = await mod.loader({
      request: new Request("https://bg.test/api/partner/v1/balance", {
        headers: { authorization: `Bearer ${key.key}` },
      }),
      params: {},
      context: {},
    });
    expect(res.status).toBe(200);
    return res.json();
  };
  const schema = () => doc.components.schemas.PartnerBalance as Json;

  test("a blocked body and a due body validate, and the validator refuses a renamed field or an unknown reason", async () => {
    // no default bank: blocked, nothing dated
    const blocked = await balance_body("bal-blocked", {
      cash: 120.5,
      liq: 33.25,
      lock_units: 12.34,
      payout_minimum: 100,
    });
    expect(blocked).toMatchObject({
      payout_blocked: "no_payout_method",
      next_payout: null,
      investments_minor: 1234,
    });
    expect(schema_errors(schema(), blocked)).toEqual([]);

    // paid by hand: still dated, though the run sends no money
    const due = await balance_body("bal-due", {
      cash: 120.5,
      payout_minimum: 100,
      payout_method: "manual_wire",
    });
    expect(due.next_payout).toEqual({
      date: expect.any(String),
      amount_minor: 12050,
    });
    expect(schema_errors(schema(), due)).toEqual([]);

    // proves the check is live
    const { savings_minor, ...renamed } = blocked;
    expect(
      schema_errors(schema(), { ...renamed, savings: savings_minor })
    ).toEqual(["$.savings_minor: missing", "$.savings: not in schema"]);
    expect(
      schema_errors(schema(), { ...blocked, payout_blocked: "paused" })
    ).toEqual(['$.payout_blocked: "paused" not in enum']);
  });

  test("payout_blocked's enum is the reasons the code gives, and null", () => {
    // a reason added to PayoutBlocked fails typecheck here until it is listed
    const reasons: Record<PayoutBlocked, true> = {
      inactive: true,
      no_payout_method: true,
      on_hold: true,
    };
    const props = (
      schema() as { properties: Record<string, { enum: unknown[] }> }
    ).properties;
    expect([...props.payout_blocked.enum].sort()).toEqual(
      [...Object.keys(reasons), null].sort()
    );
  });
});

describe("history body against the published schemas", () => {
  const schemas = doc.components.schemas as Record<string, Json>;
  /** the inline shapes of an item's `data`, found by their description */
  const inline = (needle: string) =>
    (
      schemas.PartnerHistoryItem.properties as Record<
        string,
        { oneOf: (Json & { description?: string })[] }
      >
    ).data.oneOf.find((s) => s.description?.includes(needle))!;
  const data_schema = (type: string): Json => {
    if (type === "balance.marked") return schemas.PartnerBalanceMarked;
    if (type === "balance.opening") return inline("`balance.opening`");
    if (type === "balance.correction") return inline("`balance.correction`");
    if (type === "payout.settled") return schemas.PartnerPayoutSettled;
    if (type === "payout.returned") return inline("`payout.returned`");
    return schemas.PartnerBalanceEntry;
  };

  const seed = async () => {
    const { db } = test_db.current!;
    const { npo, key } = await keyed_npo("hist-schema");
    let i = 0;
    const tx = (o: Partial<typeof bal_txs.$inferInsert>) => {
      const at = `2026-02-0${++i}T00:00:00.000Z`;
      return db.insert(bal_txs).values({
        id: `tx-hist-schema-${i}`,
        date_created: at,
        date_updated: at,
        npo_id: npo.id,
        account: "liq",
        bal_begin: 0,
        bal_end: 0,
        amount: 0,
        amount_units: 0,
        status: "final",
        account_other_id: null,
        account_other: null,
        ...o,
      });
    };
    // an opening balance, then a start that differs from the last end
    await tx({
      account_other: "donation",
      account_other_id: "don-hs",
      bal_begin: 50,
      bal_end: 150,
      amount: 100,
    });
    await tx({
      account_other: "interest",
      bal_begin: 140,
      bal_end: 141.25,
      amount: 1.25,
    });
    await tx({
      account_other: "refund",
      account_other_id: "don-hs",
      bal_begin: 141.25,
      bal_end: 140.25,
      amount: 1,
    });
    await tx({
      account_other: "adjustment",
      bal_begin: 140.25,
      bal_end: 143.25,
      amount: 3,
    });
    await tx({
      account: "lock",
      account_other: "liq",
      account_other_id: "liq-hs",
      status: "pending",
      bal_begin: 4,
      bal_end: 3.5,
      amount: 6,
      amount_units: 0.5,
    });
    await tx({
      account: "lock",
      account_other: "grant",
      account_other_id: "grant-hs",
      bal_begin: 5,
      bal_end: 4,
      amount: 12,
      amount_units: 1,
    });
    const mark_at = "2026-02-10T00:00:00.000Z";
    await db.transaction(async (pg) => {
      await pg.insert(nav_logs).values({
        date: mark_at,
        reason: "seed",
        units: 100,
        price: 12,
        is_day: true,
      });
      await pg.insert(nav_log_positions).values({
        date: mark_at,
        ticker: "CASH",
        qty: 1200,
        price: 1,
        value: 1200,
        price_date: mark_at,
      });
      await pg
        .insert(nav_holders)
        .values({ date: mark_at, npo_id: npo.id, units: 3.5 });
    });
    const paid_at = "2026-02-11T00:00:00.000Z";
    await db.insert(settlements).values({
      id: "tr-hist-schema",
      npo_id: npo.id,
      date: paid_at,
      amount: 80,
      sources: [],
      status: "returned",
    });
    await db.insert(payouts).values({
      id: "p-tr-hist-schema",
      source_id: "dist-tr-hist-schema",
      npo_id: npo.id,
      source: "donation",
      date: paid_at,
      amount: 80,
      type: "returned",
      settled_id: "tr-hist-schema",
      settled_date: paid_at,
    });
    const mod = await route_module("partner-api/routes/history");
    if (!mod.loader) throw new Error("history loader");
    const res = await mod.loader({
      request: new Request("https://bg.test/api/partner/v1/history", {
        headers: { authorization: `Bearer ${key.key}` },
      }),
      params: {},
      context: {},
    });
    expect(res.status).toBe(200);
    return res.json() as Promise<{
      items: { id: string; type: string; at: string; data: Json }[];
      next_cursor: string | null;
    }>;
  };

  test("a real history page validates, one of each item type, and the validator refuses a renamed field", async () => {
    const body = await seed();

    // the page and the item envelope, the item's data against its own shape
    const page = (
      op_of("list_history").responses!["200"] as {
        content: Record<string, { schema: Json & { properties: Json } }>;
      }
    ).content["application/json"].schema;
    expect(
      schema_errors(
        {
          ...page,
          properties: { ...page.properties, items: { type: "array" } },
        },
        body
      )
    ).toEqual([]);
    expect(new Set(body.items.map((i) => i.type))).toEqual(
      new Set([
        "balance.credited",
        "balance.moved",
        "balance.withdrawn",
        "balance.refunded",
        "balance.adjusted",
        "balance.marked",
        "balance.opening",
        "balance.correction",
        "payout.settled",
        "payout.returned",
      ])
    );
    for (const item of body.items) {
      expect(
        schema_errors(schemas.PartnerHistoryItem, { ...item, data: {} }),
        item.id
      ).toEqual([]);
      expect(
        schema_errors(data_schema(item.type), item.data),
        `${item.id} ${item.type}`
      ).toEqual([]);
    }

    // proves the check is live, on an entry of each account
    for (const account of ["savings", "investments"]) {
      const entry = body.items.find(
        (i) => "entry_id" in i.data && i.data.account === account
      )!;
      const { entry_id, ...renamed } = entry.data;
      expect(
        schema_errors(data_schema(entry.type), { ...renamed, id: entry_id }),
        account
      ).toEqual(["$.entry_id: missing", "$.id: not in schema"]);
    }
    const mark = body.items.find((i) => i.type === "balance.marked")!;
    expect(
      schema_errors(data_schema(mark.type), { ...mark.data, value_minor: 1.5 })
    ).toEqual(["$.value_minor: expected integer, got number"]);
  });
});

describe("dashboard bodies against the published schemas", () => {
  const RID = "REF-SCHEMA";
  const seeded = async () => {
    const { db } = test_db.current!;
    const npo = (await seed_npo(db, {
      name: "Schema Trust",
      referral_id: RID,
      registration_number: "EIN-DSHSCHEMA",
    }))!;
    await seed_hosted_member(db, npo.id);
    await db.insert(banking_apps).values({
      id: "101",
      npo_id: npo.id,
      status: "default",
      bank_summary: "Chase ****1234",
      date_created: "2026-06-01T00:00:00.000Z",
    });
    // far off, since this suite runs on the real clock
    await db.insert(bank_change_requests).values({
      npo_id: npo.id,
      wise_recipient_id: "202",
      bank_summary: "EUR ****9876",
      bank_statement_url: "r2://private/docs%2Fpartner-npo-1%2Fstatement.pdf",
      requested_by: "pat@example.org",
      expires_at: "2099-01-01T00:00:00.000Z",
    });
    await db.insert(referrer_payouts).values({
      referrer_npo: RID,
      date: "2026-10-02T12:00:00.000Z",
      id: "rp-schema-ret",
      amount: 30,
      transfer_id: 778,
      status: "returned",
    });
    // one row in each list, so the row shapes validate and not just the
    // empty envelopes
    await db.insert(payouts).values({
      id: "p-schema",
      source_id: "dist-schema-abcdef",
      npo_id: npo.id,
      source: "donation",
      date: "2026-11-01T00:00:00.000Z",
      amount: 42.5,
      type: "pending",
    });
    await db.insert(settlements).values({
      id: "g-schema",
      other_id: "wise-schema",
      npo_id: npo.id,
      date: "2026-09-01T00:00:00.000Z",
      amount: 300.1,
      status: "outgoing_payment_sent",
    });
    for (const account of ["liq", "lock"] as const) {
      await db.insert(bal_txs).values({
        id: `tx-schema-${account}`,
        date_created: "2026-08-10T00:00:00.000Z",
        date_updated: "2026-08-10T06:00:00.000Z",
        npo_id: npo.id,
        account,
        bal_begin: 100,
        bal_end: 125.5,
        amount: 25.5,
        amount_units: 25.5,
        status: "final",
        account_other_id: "don-schema-abcdef",
        account_other: "donation",
      });
    }
    const referred = (await seed_npo(db, {
      name: "Referred Shelter",
      registration_number: "EIN-DSHREFERRED",
      referrer_npo: RID,
    }))!;
    await db.insert(donations).values({
      id: "don-schema",
      upusd: 1,
      status: "settled",
      amount_base: 40,
      amount_tip: 0,
      amount_fee_allowance: 0,
      currency: "USD",
      frequency: "one-time",
      source: "bg-marketplace",
      via: "stripe:card",
    });
    await db.insert(dists).values({
      id: "d-schema",
      donation_id: "don-schema",
      to_id: referred.id,
      to_name: "Referred Shelter",
      status: "settled",
      date_created: "2026-10-01T00:00:00.000Z",
      amount_denom: "USD",
      net: 40,
    });
    // an owed row dated after the recovery cutoff in `@/terms`, so it
    // reaches the nonprofit (the shared fixture's gift predates it)
    await db.insert(donations).values({
      id: "don-schema-owed",
      created_at: "2026-11-01T00:00:00.000Z",
      upusd: 1,
      status: "refunded_loss",
      amount_base: 30.5,
      amount_tip: 0,
      amount_fee_allowance: 0,
      currency: "USD",
      frequency: "one-time",
      source: "bg-marketplace",
      via: "stripe:card",
    });
    const [owed] = await db
      .insert(owed_amounts)
      .values({
        donation_id: "don-schema-owed",
        npo_id: npo.id,
        source: "refund",
        source_ref: "re_don-schema-owed",
        recorded_at: "2026-11-15T00:00:00.000Z",
        received_usd: 30.5,
      })
      .returning({ id: owed_amounts.id });
    await db.insert(owed_notices).values({
      owed_id: owed!.id,
      kind: "recorded",
      created_at: "2026-11-15T00:00:00.000Z",
      sent_at: "2026-11-15T00:00:00.000Z",
    });
    // the seeded grant's run recovered it, so the run attaches to the
    // grant and the owed row carries a recovery
    await db.insert(owed_entries).values({
      owed_id: owed!.id,
      kind: "recover",
      usd: 30.5,
      reason: "grant_run",
      ref: "wise-schema",
      at: "2026-11-15T00:00:00.000Z",
    });
    return npo.id;
  };
  const body_of = async (
    npo_id: number,
    route: string,
    path: string,
    params?: Record<string, string>
  ) => {
    const mod = await route_module(route);
    if (!mod.loader) throw new Error(`${route} loader`);
    const res = await mod.loader(site_get(npo_id, path, { params }));
    expect(res.status, route).toBe(200);
    expect(res.headers.get("cache-control"), route).toBe("no-store");
    return res.json();
  };

  test("every dashboard endpoint's real body validates, and a field the schema omits fails", async () => {
    const id = await seeded();
    const cases: [string, string, keyof typeof doc.components.schemas][] = [
      ["partner-api/routes/dashboard", "/dashboard", "PartnerDashboard"],
      [
        "partner-api/routes/dashboard.payouts",
        "/dashboard/payouts",
        "PartnerDashboardPayouts",
      ],
      [
        "partner-api/routes/dashboard.grants",
        "/dashboard/grants",
        "PartnerDashboardGrants",
      ],
      [
        "partner-api/routes/dashboard.savings",
        "/dashboard/savings",
        "PartnerDashboardSavings",
      ],
      [
        "partner-api/routes/dashboard.investments",
        "/dashboard/investments",
        "PartnerDashboardInvestments",
      ],
      [
        "partner-api/routes/dashboard.banking",
        "/dashboard/banking",
        "PartnerDashboardBanking",
      ],
      [
        "partner-api/routes/dashboard.referrals",
        "/dashboard/referrals",
        "PartnerDashboardReferrals",
      ],
      [
        "partner-api/routes/dashboard.referrals.earnings",
        "/dashboard/referrals/earnings",
        "PartnerDashboardEarnings",
      ],
      [
        "partner-api/routes/dashboard.referrals.payouts",
        "/dashboard/referrals/payouts",
        "PartnerDashboardRefPayouts",
      ],
    ];
    const bodies: Record<string, any> = {};
    for (const [route, path, name] of cases) {
      const body = await body_of(id, route, path);
      bodies[name] = body;
      expect(
        schema_errors(doc.components.schemas[name] as Json, body),
        name
      ).toEqual([]);
    }
    // the seeded rows really reached the lists the schemas describe
    expect(bodies.PartnerDashboard.recent_payouts).toHaveLength(1);
    expect(bodies.PartnerDashboard.recent_grants).toHaveLength(1);
    expect(bodies.PartnerDashboardPayouts.payouts).toHaveLength(1);
    expect(bodies.PartnerDashboardGrants.grants).toHaveLength(1);
    expect(
      bodies.PartnerDashboardGrants.grants[0].deductions.items
    ).toHaveLength(1);
    expect(bodies.PartnerDashboardGrants.owed_history).toHaveLength(1);
    expect(
      bodies.PartnerDashboardGrants.owed_history[0].recoveries
    ).toHaveLength(1);
    expect(bodies.PartnerDashboardSavings.transactions).toHaveLength(1);
    expect(bodies.PartnerDashboardInvestments.transactions).toHaveLength(1);
    expect(bodies.PartnerDashboardBanking.methods).toHaveLength(1);
    expect(bodies.PartnerDashboardBanking.pending_applications).toHaveLength(1);
    expect(bodies.PartnerDashboardReferrals.referred).toHaveLength(1);
    expect(bodies.PartnerDashboardReferrals.recent_earnings).toHaveLength(1);
    expect(bodies.PartnerDashboardEarnings.earnings).toHaveLength(1);
    expect(bodies.PartnerDashboardRefPayouts.payouts).toHaveLength(1);

    // branches the loaders cannot reach while stripe routing is off in
    // tests: the row builders against their published sub-schemas
    const held_schema = (
      doc.components.schemas.PartnerDashboardPayouts as {
        properties: Record<string, Json>;
      }
    ).properties.held;
    expect(
      schema_errors(
        held_schema,
        held_row(
          {
            total: 20,
            net: 18,
            by_rail: [{ rail: "stripe", amount: 20 }],
            items: [
              { rail: "stripe", date: "2026-10-01T00:00:00.000Z", amount: 20 },
            ],
          } as never,
          "stripe"
        )
      )
    ).toEqual([]);
    const sent_schema = (
      doc.components.schemas.PartnerDashboardPayouts as {
        properties: Record<string, Json>;
      }
    ).properties.stripe_sent;
    expect(
      schema_errors(
        sent_schema,
        sent_row({
          items: [
            {
              id: "tr-schema",
              date: "2026-10-01T00:00:00.000Z",
              amount: 20,
              standing: { kind: "partial", reversed: 5 },
            },
          ],
          truncated: false,
          unsent: [
            {
              id: "don-schema-unsent",
              date: "2026-10-02T00:00:00.000Z",
              amount: 10,
              kind: "sending",
            },
          ],
          unsent_truncated: false,
          on_stripe: true,
          connected: true,
        } as never)
      )
    ).toEqual([]);
    const investments_schema = (
      doc.components.schemas.PartnerDashboardInvestments as unknown as {
        properties: Record<string, Json & { properties: Record<string, Json> }>;
      }
    ).properties;
    const composition_schema = investments_schema.fund.properties.composition;
    const composition = composition_row(
      {
        IVV: {
          id: "IVV",
          qty: 1,
          price_date: "2026-11-01",
          price: 100,
          value: 100,
        },
      },
      100
    );
    expect(composition).toEqual([{ category: "equities", pct: 100 }]);
    expect(schema_errors(composition_schema, composition)).toEqual([]);
    const performance = performance_row({
      points: [
        { date: "2026-11-23T00:00:00.000Z", perf: 105.126, invested: 100 },
      ],
      total_return: 0.05126,
    });
    expect(performance.points).toHaveLength(1);
    expect(schema_errors(investments_schema.performance, performance)).toEqual(
      []
    );
    const account_schema = (
      doc.components.schemas.PartnerDashboardBankMethod as {
        properties: Record<string, Json>;
      }
    ).properties.account;
    expect(
      schema_errors(
        account_schema,
        account_row({
          currency: "USD",
          country: "US",
          type: "aba",
          legalEntityType: "BUSINESS",
          name: { fullName: "Schema Trust" },
          displayFields: [{ label: "Account number", value: "****1234" }],
        } as never)
      )
    ).toEqual([]);

    const method = await body_of(
      id,
      "partner-api/routes/dashboard.banking.$bank_id",
      "/dashboard/banking/101",
      { bank_id: "101" }
    );
    expect(method.account_unavailable).toBe(true);
    expect(
      schema_errors(
        doc.components.schemas.PartnerDashboardBankMethod as Json,
        method
      )
    ).toEqual([]);

    // the writes' real bodies against their schemas, on this same nonprofit
    const { db } = test_db.current!;
    await db
      .update(npos)
      .set({ liq: 100, cash: 5, lock_units: 10 })
      .where(eq(npos.id, id));
    const date = "2026-01-01T00:00:00.000Z";
    await db.transaction(async (pg) => {
      await pg.insert(nav_logs).values({
        date,
        reason: "seed",
        units: 100,
        price: 10,
        price_updated: date,
      });
      await pg.insert(nav_log_positions).values({
        date,
        ticker: "CASH",
        qty: 1000,
        price: 1,
        value: 1000,
        price_date: date,
      });
    });

    let calls = 0;
    const write = async (
      route: string,
      path: string,
      method: string,
      body: object,
      status: number,
      params?: Record<string, string>
    ) => {
      const mod = await route_module(route);
      if (!mod.action) throw new Error(`${route} action`);
      const res = await mod.action(
        site_write(id, path, { method, body, idem: `spec-${++calls}`, params })
      );
      expect(res.status, route).toBe(status);
      expect(res.headers.get("cache-control"), route).toBe("no-store");
      return res.json();
    };

    const minimum = await write(
      "partner-api/routes/dashboard.payout-minimum",
      "/dashboard/payout-minimum",
      "PUT",
      { minimum_minor: 25000 },
      200
    );
    expect(
      schema_errors(
        doc.components.schemas.PartnerDashboardPayoutMinimum as Json,
        minimum
      )
    ).toEqual([]);

    const allocation = await write(
      "partner-api/routes/dashboard.allocation",
      "/dashboard/allocation",
      "PUT",
      { grants_pct: 50, savings_pct: 30, investments_pct: 20 },
      200
    );
    expect(
      schema_errors(
        doc.components.schemas.PartnerDashboardAllocation as Json,
        allocation
      )
    ).toEqual([]);
    expect(
      schema_errors(doc.components.schemas.PartnerDashboardAllocation as Json, {
        allocation: { ...allocation.allocation, cash_pct: 0 },
      })
    ).toEqual(["$.allocation.cash_pct: not in schema"]);

    const transfer = await write(
      "partner-api/routes/dashboard.transfers",
      "/dashboard/transfers",
      "POST",
      { from: "savings", amount_minor: 3000 },
      201
    );
    expect(transfer.transfer.amount_minor).toBe(3000);
    expect(
      schema_errors(
        doc.components.schemas.PartnerDashboardTransfer as Json,
        transfer
      )
    ).toEqual([]);

    const withdrawal = await write(
      "partner-api/routes/dashboard.withdrawals",
      "/dashboard/withdrawals",
      "POST",
      { from: "savings", amount_minor: 2000 },
      201
    );
    expect(withdrawal.payout.amount_minor).toBe(2000);
    expect(
      schema_errors(
        doc.components.schemas.PartnerDashboardWithdrawal as Json,
        withdrawal
      )
    ).toEqual([]);

    // an investments withdrawal carries no payout, and the schema says so
    const pending = await write(
      "partner-api/routes/dashboard.withdrawals",
      "/dashboard/withdrawals",
      "POST",
      { from: "investments", amount_minor: 1000 },
      201
    );
    expect(pending.payout).toBeUndefined();
    expect(
      schema_errors(
        doc.components.schemas.PartnerDashboardWithdrawal as Json,
        pending
      )
    ).toEqual([]);

    // already the default, so this answers without queueing a message
    const made_default = await write(
      "partner-api/routes/dashboard.banking.$bank_id.default",
      "/dashboard/banking/101/default",
      "POST",
      {},
      200,
      { bank_id: "101" }
    );
    expect(made_default.method.id).toBe("101");
    expect(
      schema_errors(
        doc.components.schemas.PartnerDashboardBankDefault as Json,
        made_default
      )
    ).toEqual([]);

    const statement = await write(
      "partner-api/routes/dashboard.banking.documents",
      "/dashboard/banking/documents?filename=statement.pdf",
      "POST",
      new TextEncoder().encode("%PDF-1.7\n%statement\n"),
      201
    );
    expect(
      schema_errors(
        doc.components.schemas.PartnerDashboardBankDocument as Json,
        statement
      )
    ).toEqual([]);

    const wise_fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: 303,
            currency: "EUR",
            details: { accountNumber: "000123456789" },
          }),
          { status: 200 }
        )
    );
    vi.stubGlobal("fetch", wise_fetch);
    const application = await write(
      "partner-api/routes/dashboard.banking.applications",
      "/dashboard/banking/applications",
      "POST",
      {
        type: "iban",
        account_holder_name: "Schema Trust",
        currency: "EUR",
        details: { legalType: "BUSINESS", iban: "DE89370400440532013000" },
        document_id: statement.document_id,
      },
      201
    ).finally(() => vi.unstubAllGlobals());
    expect(wise_fetch).toHaveBeenCalledTimes(1);
    expect(application.application.summary).toBe("EUR account ending in 6789");
    expect(
      schema_errors(
        doc.components.schemas.PartnerDashboardBankApplication as Json,
        application
      )
    ).toEqual([]);

    await db.insert(banking_apps).values({
      id: "102",
      npo_id: id,
      status: "approved",
      bank_summary: "Chase ****5678",
    });
    const deleted = await write(
      "partner-api/routes/dashboard.banking.$bank_id",
      "/dashboard/banking/102",
      "DELETE",
      {},
      200,
      { bank_id: "102" }
    );
    expect(
      schema_errors(
        doc.components.schemas.PartnerDashboardBankDeleted as Json,
        deleted
      )
    ).toEqual([]);

    // proves the check is live: a field the route sends but the schema omits
    const dash = await body_of(
      id,
      "partner-api/routes/dashboard",
      "/dashboard"
    );
    expect(
      schema_errors(doc.components.schemas.PartnerDashboard as Json, {
        ...dash,
        added: 1,
      })
    ).toEqual(["$.added: not in schema"]);
    expect(
      schema_errors(doc.components.schemas.PartnerDashboardTransfer as Json, {
        ...transfer,
        added: 1,
      })
    ).toEqual(["$.added: not in schema"]);
  });
});
