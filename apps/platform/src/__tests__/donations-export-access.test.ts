import { resolve } from "node:path";
import {
  createStaticHandler,
  matchRoutes,
  RouterContextProvider,
} from "react-router";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
vi.mock("$/pg/db", () => ({
  db: new Proxy({}, { get: (_, prop) => (test_db.current!.db as any)[prop] }),
}));
// the session is the one stand-in: the checks on it are the app's own
const session = vi.hoisted(() => vi.fn());
vi.mock("#/.server/auth/auth", () => ({
  auth: { api: { getSession: session } },
}));

import * as npo_export from "#/routes/admin.$id.donations_.export";
import * as npo_layout from "#/routes/admin.$id/route";
import * as donor_export from "#/routes/dashboard.donations_.export";
import * as donor_layout from "#/routes/dashboard/route";
import { seed_npo, seed_user } from "$/__tests__/fixtures/funds";
import { dists } from "$/pg/schema/dist";
import {
  donation_donors,
  donation_recipients,
  donations,
} from "$/pg/schema/donation";
import { user_npo_memberships } from "$/pg/schema/user";
import { create_test_db } from "$/pg/test-utils/pglite";

const handler = createStaticHandler([
  {
    path: "/admin/:id",
    middleware: npo_layout.middleware,
    children: [{ path: "donations/export", loader: npo_export.loader }],
  },
  {
    path: "/dashboard",
    middleware: donor_layout.middleware,
    children: [{ path: "donations/export", loader: donor_export.loader }],
  },
] as never);

/** the export's answer to `user`, or to nobody signed in */
async function get(path: string, user?: object): Promise<Response> {
  session.mockResolvedValue(user ? { user } : null);
  const request = new Request(`https://x.test${path}`);
  return handler.queryRoute(request, {
    requestContext: new RouterContextProvider(),
    generateMiddlewareResponse: async (query) => {
      try {
        return await query(request);
      } catch (err) {
        if (err instanceof Response) return err;
        throw err;
      }
    },
  });
}

const ids = async (res: Response) =>
  ((await res.json()) as { items: { id: string }[] }).items.map((x) => x.id);

let mine: { id: number };
let member: { id: string; email: string };
let outsider: { id: string; email: string };

/** a settled gift from `email` to `npo`; its dist is `dist-<id>` */
async function gift(id: string, npo: number, email: string, date: string) {
  const { db } = test_db.current!;
  await db.insert(donations).values({
    id,
    upusd: 1,
    status: "settled",
    amount_base: 10,
    amount_tip: 0,
    amount_fee_allowance: 0,
    currency: "USD",
    frequency: "one-time",
    source: "bg-marketplace",
    via: "stripe:card",
    created_at: date,
  });
  await db.insert(donation_donors).values({ donation_id: id, email });
  await db
    .insert(donation_recipients)
    .values({ donation_id: id, npo_id: npo, name: "Npo", type: "npo" });
  await db.insert(dists).values({
    id: `dist-${id}`,
    donation_id: id,
    to_id: npo,
    status: "settled",
    date_created: date,
    amount_denom: "USD",
    net: 9,
  });
}

beforeAll(async () => {
  test_db.current = await create_test_db();
  const { db } = test_db.current;
  mine = (await seed_npo(db, { registration_number: "EIN-MINE" }))!;
  const other = (await seed_npo(db, { registration_number: "EIN-OTHER" }))!;
  member = await seed_user(db, "member@test.com");
  outsider = await seed_user(db, "outsider@test.com");
  await db.insert(user_npo_memberships).values([
    { user_id: member.id, npo_id: mine.id },
    { user_id: outsider.id, npo_id: other.id },
  ]);
  // more than a page, all at one moment: a file joined up from pages of the
  // table would skip some of them
  for (let i = 1; i <= 12; i++) {
    await gift(`don-${i}`, mine.id, member.email, "2026-02-01T00:00:00.000Z");
  }
  await gift("theirs", other.id, outsider.email, "2026-02-02T00:00:00.000Z");
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

const twelve = Array.from({ length: 12 }, (_, i) => `don-${i + 1}`).sort();

describe("the nonprofit's donations export", () => {
  const path = () => `/admin/${mine.id}/donations/export`;

  test("holds every gift to the nonprofit and none to another", async () => {
    const res = await get(path(), member);

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect((await ids(res)).sort()).toEqual(twelve.map((x) => `dist-${x}`));
  });

  test("refuses a member of another nonprofit", async () => {
    const res = await get(path(), outsider);

    expect(res.status).toBe(403);
    expect(await res.text()).toBe("");
  });

  test("sends a signed-out visitor to sign up", async () => {
    const res = await get(path());

    expect(res.status).toBe(302);
    expect(await res.text()).toBe("");
  });
});

describe("the donor's donations export", () => {
  test("holds every gift of the donor and none of another's", async () => {
    const mine = await ids(await get("/dashboard/donations/export", member));
    expect(mine.sort()).toEqual(twelve);

    const theirs = await get("/dashboard/donations/export", outsider);
    expect(await ids(theirs)).toEqual(["theirs"]);
  });

  test("sends a signed-out visitor to sign up", async () => {
    const res = await get("/dashboard/donations/export");

    expect(res.status).toBe(302);
    expect(await res.text()).toBe("");
  });
});

test("each export sits under the layout whose checks these are", async () => {
  // what `react-router dev` sets before it loads src/routes.ts
  (globalThis as any).__reactRouterAppDirectory = resolve(
    import.meta.dirname,
    ".."
  );
  const table = await (await import("../routes")).default;
  const files = (path: string) =>
    matchRoutes(table as never, path)?.map((m) => (m.route as any).file);

  expect(files("/admin/7/donations/export")).toEqual([
    "routes/admin.$id/route.tsx",
    "routes/admin.$id.donations_.export.ts",
  ]);
  expect(files("/dashboard/donations/export")).toEqual([
    "routes/dashboard/route.tsx",
    "routes/dashboard.donations_.export.ts",
  ]);
});
