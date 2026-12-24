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
import { seed_npo } from "$/__tests__/fixtures/funds";
import type { TestDb } from "$/pg/test-utils/pglite";
import {
  seed_hosted_member,
  site_write,
} from "../../../../partner-api/src/__tests__/fixtures/partner-dashboard";

const t = vi.hoisted(() => ({ current: null as TestDb | null }));
vi.mock("$/pg/db", () => ({
  db: new Proxy({}, { get: (_, p) => Reflect.get(t.current!.db, p) }),
}));
vi.mock("@/errors/report", () => ({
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
const route =
  await import("../../../../partner-api/src/routes/dashboard.allocation");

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
        // the page saved and redirected, and the api saved the same row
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
});
