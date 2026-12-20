import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import type { HostedSiteState } from "$/pg/schema/hosted-sites";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));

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

const { loader } = await import("./quickbooks.callback");
const { create_test_db } = await import("$/pg/test-utils/pglite");
const { seed_npo } = await import("#/__tests__/fixtures/funds");
const { hosted_sites } = await import("$/pg/schema/hosted-sites");
const { npos } = await import("$/pg/schema/npo");

const db = () => test_db.current!.db;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  await db().delete(hosted_sites);
  await db().delete(npos);
});

async function seed_site(
  label: string,
  state: HostedSiteState = "live",
  ready = true
) {
  const npo = await seed_npo(db(), { registration_number: `EIN-${label}` });
  await db()
    .insert(hosted_sites)
    .values({
      npo_id: npo!.id,
      label,
      state,
      ready_at: ready ? new Date().toISOString() : null,
    });
}

// the request's own host is never where the browser is sent
const callback = (query: string) =>
  loader({
    request: new Request(`https://evil.example/quickbooks/callback${query}`),
  } as any) as Promise<Response>;

const expect_private = (res: Response) => {
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  expect(res.headers.get("set-cookie")).toBeNull();
};

const expect_refused = async (res: Response, status: number) => {
  expect(res.status).toBe(status);
  expect(res.headers.get("location")).toBeNull();
  expect(res.headers.get("content-type")).toMatch(/^text\/html/);
  expect(await res.text()).toContain("QuickBooks wasn't connected");
  expect_private(res);
};

describe("GET /quickbooks/callback", () => {
  test("sends a live, ready site's return on to its own callback with the query unchanged", async () => {
    await seed_site("hope-house");
    const query =
      "?code=AB11%2Fcd&state=hope-house.n0nce.1766200000.sig%3D&realmId=9341453";

    const res = await callback(query);

    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(
      `https://hope-house.better.giving/quickbooks/callback${query}`
    );
    expect_private(res);
  });

  test("forwards Intuit's error with a valid state, so the site can say what happened", async () => {
    await seed_site("hope-house");
    const query =
      "?error=access_denied&error_description=User%20denied&state=hope-house.x";

    const res = await callback(query);

    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(
      `https://hope-house.better.giving/quickbooks/callback${query}`
    );
  });

  test("reads the label before the first dot only", async () => {
    await seed_site("hope-house");

    await expect_refused(
      await callback("?code=c&state=nobody-here.hope-house.x"),
      404
    );
  });

  test.each([
    ["no state", "?code=c&realmId=1"],
    ["an empty state", "?code=c&state="],
    ["no dot", "?code=c&state=hope-house"],
    ["an empty label", "?code=c&state=.hope-house"],
    ["an upper-case label", "?code=c&state=Hope-House.x"],
    ["a reserved label", "?code=c&state=www.x"],
    ["a label too long for a hosted site", `?code=c&state=${"a".repeat(31)}.x`],
  ])("refuses %s with 400", async (_, query) => {
    await seed_site("hope-house");

    await expect_refused(await callback(query), 400);
  });

  test("refuses a label with no hosted site with 404", async () => {
    await expect_refused(await callback("?code=c&state=nobody-here.x"), 404);
  });

  test.each(["requested", "creating", "paused", "failed"] as const)(
    "refuses a %s site with 404",
    async (state) => {
      await seed_site("hope-house", state);

      await expect_refused(await callback("?code=c&state=hope-house.x"), 404);
    }
  );

  test("refuses a live site that is not ready yet with 404", async () => {
    await seed_site("hope-house", "live", false);

    await expect_refused(await callback("?code=c&state=hope-house.x"), 404);
  });
});
