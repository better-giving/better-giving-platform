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
// stands in for the session only: the checks on it are the app's own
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
  donation_settlements,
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

type TStatus = NonNullable<(typeof donations.$inferInsert)["status"]>;

/** a gift from `email` to `npo`; its dist is `dist-<id>` */
async function gift(
  id: string,
  npo: number,
  email: string,
  date: string,
  status: TStatus = "settled"
) {
  const { db } = test_db.current!;
  await db.insert(donations).values({
    id,
    upusd: 1,
    status,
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

/** takes in every gift seeded above */
const DATES = "?date_start=2026-01-01&date_end=2026-12-31";

describe("the nonprofit's donations export", () => {
  const path = () => `/admin/${mine.id}/donations/export`;

  test("holds every gift to the nonprofit and none to another", async () => {
    const res = await get(path(), member);

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect((await ids(res)).sort()).toEqual(twelve.map((x) => `dist-${x}`));
  });

  test.each(["", DATES])(
    "refuses a member of another nonprofit, asked with '%s'",
    async (query) => {
      const res = await get(path() + query, outsider);

      expect(res.status).toBe(403);
    }
  );

  test.each(["", DATES])(
    "turns a signed-out visitor away, asked with '%s'",
    async (query) => {
      const res = await get(path() + query);

      expect(res.status).toBe(302);
    }
  );
});

describe("the donor's donations export", () => {
  test("holds every gift of the donor and none of another's", async () => {
    const mine = await ids(await get("/dashboard/donations/export", member));
    expect(mine.sort()).toEqual(twelve);

    const theirs = await get("/dashboard/donations/export", outsider);
    expect(await ids(theirs)).toEqual(["theirs"]);
  });

  test("holds none of another's under a filter and dates", async () => {
    const res = await get(
      `/dashboard/donations/export${DATES}&status=settled`,
      outsider
    );

    expect(await ids(res)).toEqual(["theirs"]);
  });

  test.each(["", `${DATES}&status=settled`])(
    "turns a signed-out visitor away, asked with '%s'",
    async (query) => {
      const res = await get(`/dashboard/donations/export${query}`);

      expect(res.status).toBe(302);
    }
  );
});

describe("the dates of an export", () => {
  let npo: number;
  let donor: { id: string; email: string };
  const of_npo = async (query: string) =>
    ids(await get(`/admin/${npo}/donations/export?${query}`, donor));
  const of_donor = async (query: string) =>
    ids(await get(`/dashboard/donations/export?${query}`, donor));

  beforeAll(async () => {
    const { db } = test_db.current!;
    npo = (await seed_npo(db, { registration_number: "EIN-DATES" }))!.id;
    donor = await seed_user(db, "dates@test.com");
    await db
      .insert(user_npo_memberships)
      .values({ user_id: donor.id, npo_id: npo });
    const { email } = donor;
    await gift("nov", npo, email, "2025-11-30T23:59:59.500Z");
    await gift("dec-first", npo, email, "2025-12-01T00:00:00.000Z");
    // made in December, settled in January
    await gift("dec-30", npo, email, "2025-12-30T12:00:00.000Z");
    await gift("dec-last", npo, email, "2025-12-31T23:59:59.500Z");
    await gift("refund", npo, email, "2026-01-05T12:00:00.000Z", "refunded");
    await gift("loss", npo, email, "2026-01-06T12:00:00.000Z", "refunded_loss");
    await db.insert(donation_settlements).values({
      donation_id: "dec-30",
      sttl_id: "ch-dec-30",
      date: "2026-01-02T12:00:00.000Z",
      currency: "USD",
      net: 9,
      fee: 1,
    });
  });

  const december = "date_start=2025-12-01&date_end=2025-12-31";
  const january = "date_start=2026-01-01&date_end=2026-01-31";

  test("a donor's gift goes by the day it was made, both end days whole", async () => {
    expect(await of_donor(december)).toEqual([
      "dec-last",
      "dec-30",
      "dec-first",
    ]);
    expect(await of_donor(january)).toEqual(["loss", "refund"]);
  });

  test("a nonprofit's gift goes by its settlement day, else the day it was made", async () => {
    expect(await of_npo(december)).toEqual(["dist-dec-last", "dist-dec-first"]);
    expect(await of_npo(january)).toEqual([
      "dist-loss",
      "dist-refund",
      "ch-dec-30",
    ]);
  });

  test("one date alone leaves the other side open", async () => {
    expect(await of_donor("date_end=2025-11-30")).toEqual(["nov"]);
    expect(await of_donor("date_start=2025-12-31")).toEqual([
      "loss",
      "refund",
      "dec-last",
    ]);
    expect(await of_npo("date_end=2025-11-30")).toEqual(["dist-nov"]);
  });

  test("a range may end after today", async () => {
    const end = `date_end=${new Date().getUTCFullYear() + 1}-12-31`;

    expect(await of_donor(end)).toHaveLength(6);
    expect((await of_npo(end)).length).toBeGreaterThan(0);
  });

  test.each(["2025-13-01", "soon"])("%s is no date", async (date) => {
    const query = `?date_start=${date}`;

    expect(
      (await get(`/dashboard/donations/export${query}`, donor)).status
    ).toBe(400);
    expect(
      (await get(`/admin/${npo}/donations/export${query}`, donor)).status
    ).toBe(400);
  });

  test("a donor's file also keeps to the statuses, Refunded being both kinds", async () => {
    expect(await of_donor("status=refunded")).toEqual(["loss", "refund"]);
    expect(await of_donor(`${january}&status=settled`)).toEqual([]);
    expect(await of_donor("status=settled,refunded")).toHaveLength(6);
  });
});

test("each export sits under the layout whose checks these are", async () => {
  // what `@react-router/dev` sets before it loads src/routes.ts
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
