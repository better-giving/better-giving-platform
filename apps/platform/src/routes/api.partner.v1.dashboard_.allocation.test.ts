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
import { seed_npo } from "#/__tests__/fixtures/funds";
import {
  seed_hosted_member,
  site_get,
  site_write,
} from "#/__tests__/fixtures/partner-dashboard";
import type { TestDb } from "$/pg/test-utils/pglite";

const t = vi.hoisted(() => ({ current: null as TestDb | null }));
vi.mock("$/pg/db", () => ({
  db: new Proxy({}, { get: (_, p) => Reflect.get(t.current!.db, p) }),
}));
vi.mock("#/errors/report", () => ({
  report_error: vi.fn(),
  report_degraded: vi.fn(),
  report_degraded_null: vi.fn(() => null),
}));
vi.mock("$/kit/queue", () => ({ schedule: vi.fn(async () => {}) }));
vi.mock("#/.server/auth", async () =>
  (await import("$/auth/test-utils")).make_auth_mock()
);
vi.mock("#/.server/toast", async () => {
  const { redirect } = await import("react-router");
  return {
    redirectWithSuccess: vi.fn((url: string) => redirect(url)),
    dataWithSuccess: vi.fn((d: unknown) => d),
  };
});

const { create_test_db } = await import("$/pg/test-utils/pglite");
const { hosted_sites } = await import("$/pg/schema/hosted-sites");
const { npo_status_audit, npos } = await import("$/pg/schema/npo");
const { partner_members } = await import("$/pg/schema/partner");
const { rate_limit_windows } = await import("$/pg/schema/rate-limit");
const { admin_ctx } = await import("#/.server/auth");
const { endowUpdate } = await import("#/pages/admin/endow-update-action");
const route = await import("./api.partner.v1.dashboard_.allocation");
const dashboard = await import("./api.partner.v1.dashboard");

const db = () => t.current!.db;

beforeAll(async () => {
  t.current = await create_test_db();
}, 30_000);
afterAll(async () => {
  await t.current?.client.close();
});
beforeEach(async () => {
  for (const tb of [
    rate_limit_windows,
    partner_members,
    hosted_sites,
    npo_status_audit,
    npos,
  ])
    await db().delete(tb);
});

/** a hosted nonprofit whose site's member has money access unless
 * `members` says otherwise */
const hosted = async (
  over: Parameters<typeof seed_npo>[1] = {},
  members?: { email: string; money: boolean }[] | null
) => {
  const npo = (await seed_npo(db(), { name: "Bright Path Trust", ...over }))!;
  await seed_hosted_member(
    db(),
    npo.id,
    members === undefined ? {} : { members }
  );
  return npo.id;
};

const json = async (r: unknown) => {
  const res = r as Response;
  return {
    status: res.status,
    cc: res.headers.get("cache-control"),
    body: await res.json(),
  };
};

const stored = async (npo_id: number) => {
  const [row] = await db()
    .select({ allocation: npos.allocation })
    .from(npos)
    .where(eq(npos.id, npo_id));
  return row?.allocation ?? null;
};

const put = (id: number, body: unknown, o: object = {}) =>
  route.action(
    site_write(id, "/dashboard/allocation", { method: "PUT", body, ...o })
  );

const split = (
  grants_pct: number,
  savings_pct: number,
  investments_pct: number
) => ({
  grants_pct,
  savings_pct,
  investments_pct,
});

/** the donations page's own save, as its allocation editor sends it */
const page_save = (npo_id: number, allocation: unknown) =>
  (endowUpdate({ redirect: "." }) as any)({
    request: new Request("http://localhost/admin/1/donations", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ allocation }),
    }),
    params: { id: String(npo_id) },
    context: {
      get: (key: unknown) => (key === admin_ctx ? npo_id : undefined),
    },
  });

describe("PUT allocation", () => {
  test("sets the split through the npo update path and answers it", async () => {
    const id = await hosted();

    const r = await json(await put(id, split(50, 30, 20)));

    expect(r).toEqual({
      status: 200,
      cc: "no-store",
      body: { allocation: split(50, 30, 20) },
    });
    // grants is the page's cash, savings its liq, investments its lock
    expect(await stored(id)).toEqual({ cash: 50, liq: 30, lock: 20 });
  });

  test("the same split again answers the same and leaves the same row", async () => {
    const id = await hosted();

    const first = await json(await put(id, split(0, 0, 100)));
    const again = await json(await put(id, split(0, 0, 100)));

    expect(again).toEqual(first);
    expect(await stored(id)).toEqual({ cash: 0, liq: 0, lock: 100 });
  });

  test("a split off 100 is refused in the page's words, and writes nothing", async () => {
    const id = await hosted({ allocation: { cash: 100, liq: 0, lock: 0 } });

    for (const body of [split(50, 30, 10), split(50, 30, 30), split(0, 0, 0)]) {
      const r = await json(await put(id, body));
      expect(r.status).toBe(422);
      expect(r.body.code).toBe("unprocessable");
      expect(r.body.detail).toBe("Allocation must sum to 100%");
      // the sum belongs to no one field
      expect(r.body.errors).toBeUndefined();
    }
    expect(await stored(id)).toEqual({ cash: 100, liq: 0, lock: 0 });
  });

  test("a percent out of range is refused in the page's words, naming each such field", async () => {
    const id = await hosted();

    const over = await json(await put(id, split(-10, 110, 0)));
    expect(over.status).toBe(422);
    expect(over.body.code).toBe("unprocessable");
    // the page reports its first issue, and its schema reads savings first
    expect(over.body.detail).toBe(
      "Invalid value: Expected <=100 but received 110"
    );
    // while errors keep the body's order
    expect(over.body.errors).toEqual([
      { path: "grants_pct", message: "is not valid" },
      { path: "savings_pct", message: "is not valid" },
    ]);

    const under = await json(await put(id, split(50, 60, -10)));
    expect(under.status).toBe(422);
    expect(under.body.detail).toBe(
      "Invalid value: Expected >=0 but received -10"
    );
    expect(under.body.errors).toEqual([
      { path: "investments_pct", message: "is not valid" },
    ]);

    expect(await stored(id)).toBeNull();
  });

  test("all three out of range are all named, so one retry can fix them", async () => {
    const id = await hosted();

    // whole numbers pass the body's shape and reach the page's range rule
    const r = await json(await put(id, split(120, -10, -10)));

    expect(r.status).toBe(422);
    expect(r.body.code).toBe("unprocessable");
    expect(r.body.detail).toBe("Invalid value: Expected >=0 but received -10");
    expect(r.body.errors).toEqual([
      { path: "grants_pct", message: "is not valid" },
      { path: "savings_pct", message: "is not valid" },
      { path: "investments_pct", message: "is not valid" },
    ]);
    expect(await stored(id)).toBeNull();
  });

  test("every split answers as the donations page's own save does", async () => {
    const id = await hosted();

    for (const [cash, liq, lock] of [
      [50, 30, 10],
      [110, -10, 0],
      [50, 60, -10],
      [0, 101, -1],
      [40, 40, 20],
    ] as const) {
      const page = await page_save(id, { cash, liq, lock });
      const page_row = await stored(id);
      await db().update(npos).set({ allocation: null }).where(eq(npos.id, id));

      const api = await json(await put(id, split(cash, liq, lock)));
      const api_row = await stored(id);
      await db().update(npos).set({ allocation: null }).where(eq(npos.id, id));

      if (page instanceof Response) {
        // the page saved and redirected: so did the api, to the same row
        expect(page.status).toBe(302);
        expect(api.status).toBe(200);
        expect(api_row).toEqual(page_row);
      } else {
        expect(page.init.status).toBe(400);
        expect(api.status).toBe(422);
        expect(api.body.detail).toBe(page.data.error);
        expect(api_row).toBeNull();
        expect(page_row).toBeNull();
      }
    }
  });

  test("a malformed body is a 400 naming the field, and one that is not JSON says so", async () => {
    const id = await hosted();

    for (const [body, path] of [
      [{ grants_pct: 100, savings_pct: 0 }, "investments_pct"],
      [split(50.5, 49.5, 0), "grants_pct"],
      [{ ...split(100, 0, 0), savings_pct: "0" }, "savings_pct"],
      [{ ...split(100, 0, 0), npo_id: 1 }, "npo_id"],
      [{ cash: 100, liq: 0, lock: 0, ...split(100, 0, 0) }, "cash"],
    ] as const) {
      const r = await json(await put(id, body));
      expect(r.status).toBe(400);
      expect(r.body.code).toBe("invalid_request");
      expect(r.body.errors.map((e: { path: string }) => e.path)).toContain(
        path
      );
      // the caller's own value is never quoted back
      for (const e of r.body.errors) expect(e.message).toBe("is not valid");
    }

    const raw = await json(await put(id, "{not json"));
    expect(raw.status).toBe(400);
    expect(raw.body.code).toBe("invalid_request");
    expect(raw.body.detail).toBe("The body is not JSON.");

    expect(await stored(id)).toBeNull();
  });

  test("another method, and a read, do not exist here", async () => {
    const id = await hosted();

    for (const method of ["POST", "PATCH", "DELETE"]) {
      const r = await json(
        await route.action(
          site_write(id, "/dashboard/allocation", {
            method,
            body: split(100, 0, 0),
          })
        )
      );
      expect(r.status).toBe(404);
      expect(r.body.code).toBe("not_found");
    }

    const read = await json(
      await route.loader(site_get(id, "/dashboard/allocation"))
    );
    expect(read.status).toBe(404);
    expect(read.body.code).toBe("not_found");
    expect(await stored(id)).toBeNull();
  });
});

describe("the member gate on PUT allocation", () => {
  test("a member without money access is forbidden", async () => {
    const id = await hosted({}, [{ email: "pat@example.org", money: false }]);

    const r = await json(await put(id, split(50, 50, 0)));

    expect(r.status).toBe(403);
    expect(r.body.code).toBe("member_forbidden");
    expect(await stored(id)).toBeNull();
  });

  test("no member header is a 400 naming it", async () => {
    const id = await hosted();

    const r = await json(await put(id, split(50, 50, 0), { member: null }));

    expect(r.status).toBe(400);
    expect(r.body.code).toBe("invalid_request");
    expect(r.body.errors[0].path).toBe("Better-Giving-Member");
    expect(await stored(id)).toBeNull();
  });

  test("a nonprofit with no hosted site has no valid key", async () => {
    const npo = (await seed_npo(db(), {}))!;

    const r = await json(await put(npo.id, split(50, 50, 0)));

    expect(r.status).toBe(401);
    expect(r.body.code).toBe("key_invalid");
    expect(await stored(npo.id)).toBeNull();
  });

  test("a write touches only the key's nonprofit", async () => {
    const a = await hosted({ registration_number: "EIN-ALLOC-A" });
    const b = await hosted({
      registration_number: "EIN-ALLOC-B",
      allocation: { cash: 100, liq: 0, lock: 0 },
    });

    const r = await json(await put(a, split(20, 30, 50)));

    expect(r.status).toBe(200);
    expect(await stored(a)).toEqual({ cash: 20, liq: 30, lock: 50 });
    expect(await stored(b)).toEqual({ cash: 100, liq: 0, lock: 0 });
  });
});

describe("GET dashboard after PUT allocation", () => {
  test("a split the api sets is the one the dashboard reads back", async () => {
    const id = await hosted();

    await put(id, split(60, 0, 40));
    const r = await json(await dashboard.loader(site_get(id, "/dashboard")));

    expect(r.body.allocation).toEqual(split(60, 0, 40));
  });
});
