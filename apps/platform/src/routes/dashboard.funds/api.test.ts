import { eq } from "drizzle-orm";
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
import { seed_fund, seed_npo, seed_user } from "$/__tests__/fixtures/funds";
import { doc_args } from "$/__tests__/fixtures/route-args";
import { user } from "$/pg/schema/auth";
import {
  campaign_approvals,
  campaign_members,
  campaigns,
  supporter_campaigns,
} from "$/pg/schema/campaign";
import { fund_members, funds } from "$/pg/schema/fund";
import { npos } from "$/pg/schema/npo";
import { user_fund_memberships } from "$/pg/schema/user";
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

vi.mock("#/.server/auth", async () =>
  (await import("$/auth/test-utils")).make_auth_mock({
    session: {} as any,
    user_ctx: true,
  })
);

const { user_funds: loader } = await import("./api");
const { user_ctx } = await import("#/.server/auth");
const { sc_approve, sc_create, sc_decline, sc_end_by_supporter, sc_send } =
  await import("$/pg/queries/supporter-campaign");
const { create_test_db } = await import("$/pg/test-utils/pglite");

const db = () => test_db.current!.db;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

let me: Awaited<ReturnType<typeof seed_user>>;
let npo: Awaited<ReturnType<typeof seed_npo>>;

beforeEach(async () => {
  await db().delete(campaign_approvals);
  await db().delete(supporter_campaigns);
  await db().delete(campaign_members);
  await db().delete(campaigns);
  await db().delete(user_fund_memberships);
  await db().delete(fund_members);
  await db().delete(funds);
  await db().delete(npos);
  await db().delete(user);
  me = await seed_user(db(), "ada@test.com", "Ada", "Lovell");
  npo = await seed_npo(db(), {
    name: "Riverside Food Bank",
    published: true,
    fund_opt_in: true,
    image: "https://img.co/npo.png",
  });
});

const page_of = (name: string, more: Record<string, unknown> = {}) =>
  parse(supporter_page, {
    name,
    slug: name.toLowerCase().replaceAll(" ", "-"),
    story: JSON.stringify([
      {
        _type: "block",
        _key: "a",
        style: "normal",
        markDefs: [],
        children: [{ _type: "span", _key: "b", text: "Meals.", marks: [] }],
      },
    ]),
    ...more,
  });

async function start(
  name: string,
  to: "draft" | "waiting" | "declined" | "live" | "ended",
  more?: Record<string, unknown>
) {
  const page = page_of(name, more);
  const id = await sc_create({ npo_id: npo.id, supporter_id: me.id, page });
  if (to === "draft") return id;
  const sent = await sc_send(me.id, id, page);
  if (typeof sent !== "object") throw new Error(sent);
  const { request_id } = sent;
  if (to === "waiting") return id;
  if (to === "declined") {
    await sc_decline({ npo_id: npo.id, id, request_id, message: null });
    return id;
  }
  await sc_approve({
    npo_id: npo.id,
    id,
    request_id,
    admin: { id: me.id, name: "Bo Admin" },
    statement: "Approved.",
  });
  if (to === "ended") await sc_end_by_supporter(me.id, id);
  return id;
}

const load = (as: { id: string } = me) =>
  loader({
    ...doc_args(new Request("http://localhost/dashboard/funds")),
    context: new Map([[user_ctx, as]]),
  } as any);

describe("my campaigns", () => {
  it("lists campaigns by what needs the supporter first, beside older funds", async () => {
    await start("Over", "ended");
    await start("Running", "live");
    await start("Asked", "waiting");
    await start("Begun", "draft");
    await start("Turned down", "declined");
    const older_id = "0190a1b2-0000-7000-8000-000000000001";
    await seed_fund(db(), {
      id: older_id,
      name: "Older fund",
      creator_id: me.id,
      npo_owner: null,
      members: [npo.id],
    });
    await db()
      .insert(user_fund_memberships)
      .values({ user_id: me.id, fund_id: older_id });

    const { campaigns: list, funds: older } = await load();
    expect(list.map((x) => [x.name, x.status])).toEqual([
      ["Turned down", "declined"],
      ["Begun", "draft"],
      ["Asked", "waiting"],
      ["Running", "live"],
      ["Over", "ended"],
    ]);
    expect(older.map((x) => x.name)).toEqual(["Older fund"]);
  });

  it("gives money only to a campaign that has been live", async () => {
    await start("Asked", "waiting", { target_number: 3000 });
    await start("Running", "live", { target_number: 3000 });
    const { campaigns: list } = await load();
    expect(list).toMatchObject([
      { name: "Asked", npo_name: npo.name, raised: null, goal: null },
      { name: "Running", raised: 0, goal: 3000 },
    ]);
  });

  it("shows the page's photo, or the nonprofit's own image without one", async () => {
    await start("Asked", "waiting");
    await start("Begun", "draft", { banner: "https://img.co/meals.png" });
    const { campaigns: list } = await load();
    expect(list.map((x) => x.image)).toEqual([
      "https://img.co/meals.png",
      npo.image,
    ]);
  });

  it("ends a campaign whose end date passed, on that date", async () => {
    const id = await start("Running", "live");
    const ends_at = "2020-01-01T00:00:00.000Z";
    await db().update(campaigns).set({ ends_at }).where(eq(campaigns.id, id));
    const [row] = (await load()).campaigns;
    expect(row.status).toBe("ended");
    expect(Date.parse(row.ends_at!)).toBe(Date.parse(ends_at));
  });

  it("keeps another person's campaigns out", async () => {
    await start("Running", "live");
    const other = await seed_user(db(), "bo@test.com");
    expect((await load(other)).campaigns).toEqual([]);
  });
});
