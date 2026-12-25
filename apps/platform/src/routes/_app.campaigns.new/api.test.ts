import { parse } from "valibot";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { supporter_page } from "@/campaign/supporter";
import { doc_args } from "$/__tests__/fixtures/route-args";
import { user } from "$/pg/schema/auth";
import { supporter_campaigns } from "$/pg/schema/campaign";
import { npos } from "$/pg/schema/npo";
import { registrations } from "$/pg/schema/registration";
import { user_npo_memberships } from "$/pg/schema/user";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const session_mock = vi.hoisted(() => ({
  user: undefined as { id: string; role: string } | undefined,
}));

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

vi.mock("#/.server/auth", async () =>
  (await import("$/auth/test-utils")).make_auth_mock({
    session: session_mock,
  })
);

vi.mock("$/clef", () => ({ clef_choices: vi.fn() }));
vi.mock("$/supporter-campaign-notices", () => ({ notify_requested: vi.fn() }));

const { loader, action } = await import("./api");
const { sc_create } = await import("$/pg/queries/supporter-campaign");
const { to_auth } = await import("#/.server/auth");
const { create_test_db } = await import("$/pg/test-utils/pglite");

const USER_ID = "u1";

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  vi.mocked(to_auth).mockClear();
  session_mock.user = undefined;
  const db = test_db.current!.db;
  await db.delete(supporter_campaigns);
  await db.delete(registrations);
  await db.delete(user_npo_memberships);
  await db.delete(npos);
  await db.delete(user);
  await db.insert(user).values({
    id: USER_ID,
    name: "Ada Admin",
    email: "ada@test.com",
    emailVerified: false,
    createdAt: new Date(),
    updatedAt: new Date(),
    first_name: "Ada",
    last_name: "Admin",
  });
});

async function npo(
  name: string,
  overrides: Partial<typeof npos.$inferInsert> = {}
) {
  const [row] = await test_db
    .current!.db.insert(npos)
    .values({
      registration_number: crypto.randomUUID(),
      name,
      endow_designation: "Charity",
      overview_pt: "[]",
      hq_country: "United States",
      published: true,
      fund_opt_in: true,
      ...overrides,
    })
    .returning();
  return row!;
}

/** an approved application, which says where a nonprofit is */
async function place(npo_id: number, city: string, updated_at?: string) {
  await test_db.current!.db.insert(registrations).values({
    id: crypto.randomUUID(),
    r_id: USER_ID,
    o_city: city,
    o_state: "OR",
    status: "03",
    status_approved_npo_id: npo_id,
    updated_at,
  });
}

async function member(npo_id: number) {
  await test_db.current!.db.insert(user_npo_memberships).values({
    user_id: USER_ID,
    npo_id,
  });
}

function call(which: "loader" | "action", url: string) {
  const request = new Request(url, {
    method: which === "action" ? "POST" : "GET",
  });
  const fn = which === "action" ? action : loader;
  return fn({ ...doc_args(request), params: {} } as any) as Promise<any>;
}

const names = (xs: { name: string }[]) => xs.map((x) => x.name);

describe("/campaigns/new", () => {
  it.each(["loader", "action"] as const)(
    "%s sends an unsigned visitor to sign-in",
    async (which) => {
      const res = await call(which, "https://x/campaigns/new?npo=3");
      expect(res.status).toBe(401);
      const [back_to] = vi.mocked(to_auth).mock.calls[0]!;
      expect(String(back_to)).toBe("https://x/campaigns/new?npo=3");
    }
  );

  it("opens Campaigns → New for a nonprofit in ?npo= that the person administers", async () => {
    const first = await npo("First");
    const named = await npo("Named", { published: false });
    await member(first.id);
    await member(named.id);
    session_mock.user = { id: USER_ID, role: "user" };

    const res = await call("loader", `https://x/campaigns/new?npo=${named.id}`);

    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe(
      `/admin/${named.id}/campaigns/new`
    );
  });

  it("lists the person's own nonprofits apart from the others", async () => {
    const own = await npo("Own Shelter", {
      published: false,
      fund_opt_in: false,
    });
    await member(own.id);
    await npo("Zebra Rescue");
    await npo("apple Orchard Trust");
    session_mock.user = { id: USER_ID, role: "user" };

    const res = await call("loader", "https://x/campaigns/new");

    expect(res).toMatchObject({ view: "choose", page: 1, pages: 1, total: 2 });
    expect(names(res.own)).toEqual(["Own Shelter"]);
    expect(names(res.items)).toEqual(["apple Orchard Trust", "Zebra Rescue"]);
  });

  it("leaves out nonprofits that are unpublished, inactive or take no supporter campaigns", async () => {
    await npo("Open");
    await npo("Hidden", { published: false });
    await npo("Closed", { active: false });
    await npo("Opted Out", { fund_opt_in: false });
    session_mock.user = { id: USER_ID, role: "user" };

    const res = await call("loader", "https://x/campaigns/new");

    expect(names(res.items)).toEqual(["Open"]);
    expect(res.total).toBe(1);
  });

  it("searches by name, names that begin with the query first", async () => {
    const own = await npo("Rivers For All");
    await member(own.id);
    await npo("Clean River Fund");
    await npo("Riverside Food Bank");
    await npo("100% Kind");
    session_mock.user = { id: USER_ID, role: "user" };

    const river = await call("loader", "https://x/campaigns/new?query=river");
    expect(names(river.own)).toEqual(["Rivers For All"]);
    expect(names(river.items)).toEqual([
      "Riverside Food Bank",
      "Clean River Fund",
    ]);

    const percent = await call("loader", "https://x/campaigns/new?query=%25");
    expect(names(percent.items)).toEqual(["100% Kind"]);
  });

  it("shows where a nonprofit is from its latest approved application", async () => {
    const row = await npo("Placed");
    await place(row.id, "Bend", "2024-01-01T00:00:00Z");
    await place(row.id, "Salem", "2025-01-01T00:00:00Z");
    await npo("Unplaced");
    session_mock.user = { id: USER_ID, role: "user" };

    const res = await call("loader", "https://x/campaigns/new");

    expect(res.items).toMatchObject([
      { id: row.id, name: "Placed", city: "Salem", state: "OR" },
      { name: "Unplaced", city: null, state: null },
    ]);
  });

  it("keeps the order and each nonprofit's place across pages", async () => {
    const two = (i: number) => String(i).padStart(2, "0");
    const first = Array.from({ length: 22 }, (_, i) => `River ${two(i)}`);
    const rest = ["A river trust", "a River union", "Big River"];
    const sorted = [...first, ...rest];
    for (const name of [...rest, ...first].reverse()) {
      await place((await npo(name)).id, `${name} town`);
    }
    session_mock.user = { id: USER_ID, role: "user" };

    const pages = [];
    for (const n of [1, 2]) {
      pages.push(
        await call("loader", `https://x/campaigns/new?query=river&page=${n}`)
      );
    }

    expect(pages).toMatchObject([
      { page: 1, pages: 2, total: 25 },
      { page: 2, pages: 2, total: 25 },
    ]);
    const seen = pages.map((x) =>
      x.items.map((o: { name: string; city: string }) => [o.name, o.city])
    );
    const placed = sorted.map((name) => [name, `${name} town`]);
    expect(seen).toEqual([placed.slice(0, 20), placed.slice(20)]);
  });

  it("opens the form for another nonprofit that takes supporter campaigns", async () => {
    const row = await npo("Open", { slug: "open" });
    session_mock.user = { id: USER_ID, role: "user" };

    const res = await call("loader", `https://x/campaigns/new?npo=${row.id}`);

    expect(res).toMatchObject({
      view: "form",
      npo: { id: row.id, name: "Open", slug: "open" },
      origin: "https://x",
    });
  });

  it.each([
    ["unpublished", { published: false }],
    ["opted out", { fund_opt_in: false }],
  ])(
    "goes back to the chooser from the form of an %s nonprofit",
    async (_, over) => {
      const row = await npo("Shut", over);
      session_mock.user = { id: USER_ID, role: "user" };

      const res = await call("loader", `https://x/campaigns/new?npo=${row.id}`);

      expect(res.status).toBe(302);
      expect(res.headers.get("Location")).toBe("/campaigns/new");
    }
  );

  it.each(["loader", "action"] as const)(
    "%s goes back to the chooser for an unknown nonprofit",
    async (which) => {
      session_mock.user = { id: USER_ID, role: "user" };
      const res = await call(which, "https://x/campaigns/new?npo=999999");
      expect(res.headers.get("Location")).toBe("/campaigns/new");
    }
  );
});

describe("changing a draft's nonprofit", () => {
  const page = parse(supporter_page, { name: "Winter meals" });

  it("offers every open nonprofit but the person's own", async () => {
    const own = await npo("Own");
    await member(own.id);
    const row = await npo("First Pick");
    await npo("Second Pick");
    const id = await sc_create({ npo_id: row.id, supporter_id: USER_ID, page });
    session_mock.user = { id: USER_ID, role: "user" };

    const res = await call("loader", `https://x/campaigns/new?draft=${id}`);

    expect(res).toMatchObject({ view: "choose", draft: id, own: [] });
    expect(names(res.items)).toEqual(["First Pick", "Second Pick"]);
  });

  it("starts over for a draft that belongs to someone else", async () => {
    await test_db.current!.db.insert(user).values({
      id: "u2",
      name: "Bo Other",
      email: "bo@test.com",
      emailVerified: false,
      createdAt: new Date(),
      updatedAt: new Date(),
      first_name: "Bo",
      last_name: "Other",
    });
    const row = await npo("Pick");
    const id = await sc_create({ npo_id: row.id, supporter_id: "u2", page });
    session_mock.user = { id: USER_ID, role: "user" };

    const res = await call("loader", `https://x/campaigns/new?draft=${id}`);

    expect(res.headers.get("Location")).toBe("/campaigns/new");
  });
});
