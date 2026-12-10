import { RouterContextProvider } from "react-router";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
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

vi.mock("$/kit/queue", () => ({
  receiver: {},
  client: {},
  enqueue: vi.fn(),
  don_dist: vi.fn(),
  verify_qstash: vi.fn(),
}));

// the real middleware is under test; only the session it reads is faked
vi.mock("#/.server/auth/auth", () => ({
  auth: { api: { getSession: vi.fn() } },
}));
vi.mock("#/.server/auth/to-auth", () => ({ to_auth: vi.fn() }));
vi.mock("#/.server/auth", async () => {
  const m = await import("#/.server/auth/middleware");
  return {
    admin_ctx: m.admin_ctx,
    user_ctx: m.user_ctx,
    npo_admin_mdlwr: m.npo_admin_mdlwr,
  };
});

vi.mock("#/.server/toast", () => ({
  dataWithSuccess: vi.fn((_d: unknown, msg: string) => ({ toast: msg })),
  dataWithError: vi.fn((_d: unknown, msg: string) => ({ error: msg })),
}));

import { and, eq } from "drizzle-orm";
import { npo_admin_mdlwr, user_ctx } from "#/.server/auth";
import { seed_fund, seed_npo, seed_user } from "#/__tests__/fixtures/funds";
import { user } from "$/pg/schema/auth";
import { campaigns } from "$/pg/schema/campaign";
import { fund_members, funds } from "$/pg/schema/fund";
import { npos } from "$/pg/schema/npo";
import { user_npo_memberships } from "$/pg/schema/user";
import { create_test_db } from "$/pg/test-utils/pglite";
import { action } from "../api";

const db = () => test_db.current!.db;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  await db().delete(campaigns);
  await db().delete(funds);
  await db().delete(user_npo_memberships);
  await db().delete(npos);
  await db().delete(user);
});

const FUTURE = "2099-01-01T00:00:00.000Z";
const PAST = "2020-01-02T00:00:00.000Z";

async function setup() {
  const npo = await seed_npo(db(), {
    registration_number: "EIN-FEATURE",
    name: "Feature NPO",
  });
  const other = await seed_npo(db(), {
    registration_number: "EIN-OTHER",
    name: "Other NPO",
  });
  const admin = await seed_user(db(), "admin@test.com", "Ada", "Admin");
  const outsider = await seed_user(db(), "out@test.com", "Out", "Sider");
  await db()
    .insert(user_npo_memberships)
    .values({ user_id: admin.id, npo_id: npo.id });
  const supporter = (n: number, vals: object = {}) =>
    seed_fund(db(), {
      id: `ffffffff-000${n}-000${n}-000${n}-00000000000${n}`,
      name: `Drive ${n}`,
      npo_owner: other.id,
      creator_id: outsider.id,
      published: true,
      expiration: FUTURE as any,
      members: [npo.id, other.id],
      ...vals,
    });
  return { npo, other, admin, outsider, supporter };
}

/** the args a route action gets; the context carries the signed-in user */
function args_for(
  npo_id: number,
  who: { id: string; role?: string | null },
  body: Record<string, string>
) {
  const context = new RouterContextProvider();
  context.set(user_ctx, who as any);
  const form = new FormData();
  for (const [k, v] of Object.entries(body)) {
    // a test's `intent: "feature"` posts the star's own field, as the row does
    if (k === "intent") continue;
    form.set(
      k === "fund_id" && body.intent === "feature" ? "feature_fund_id" : k,
      v
    );
  }
  return {
    request: new Request(`http://x/admin/${npo_id}/funds`, {
      method: "POST",
      body: form,
    }),
    params: { id: String(npo_id) },
    context,
  } as any;
}

/** the route as the router runs it: the access check, then the action */
const post = async (
  npo_id: number,
  who: { id: string; role?: string | null },
  body: Record<string, string>
) => {
  const args = args_for(npo_id, who, body);
  let result: any;
  await npo_admin_mdlwr(args, async () => {
    result = await action(args);
    return result;
  });
  return result;
};

const featured_of = async (npo_id: number) =>
  (await db().select().from(npos).where(eq(npos.id, npo_id)))[0]
    ?.featured_fund_id;

describe("featuring a supporter campaign", () => {
  it("stars a campaign the nonprofit is part of", async () => {
    const { npo, admin, supporter } = await setup();
    const fund = await supporter(1);

    const res = await post(npo.id, admin, {
      fund_id: fund.id,
      intent: "feature",
      featured: "true",
    });

    expect(res.toast).toMatch(/Featured/);
    expect(await featured_of(npo.id)).toBe(fund.id);
  });

  it("keeps one featured per nonprofit: starring another moves the star", async () => {
    const { npo, admin, supporter } = await setup();
    const a = await supporter(1);
    const b = await supporter(2);

    await post(npo.id, admin, {
      fund_id: a.id,
      intent: "feature",
      featured: "true",
    });
    await post(npo.id, admin, {
      fund_id: b.id,
      intent: "feature",
      featured: "true",
    });

    expect(await featured_of(npo.id)).toBe(b.id);
  });

  it("unfeatures when the featured campaign is starred again", async () => {
    const { npo, admin, supporter } = await setup();
    const fund = await supporter(1);

    await post(npo.id, admin, {
      fund_id: fund.id,
      intent: "feature",
      featured: "true",
    });
    const res = await post(npo.id, admin, {
      fund_id: fund.id,
      intent: "feature",
      featured: "false",
    });

    expect(res.toast).toMatch(/No longer featured/);
    expect(await featured_of(npo.id)).toBeNull();
  });

  it("lands the same on a repeated post, never flipping", async () => {
    const { npo, admin, supporter } = await setup();
    const fund = await supporter(1);
    const on = { feature_fund_id: fund.id, featured: "true" };

    await post(npo.id, admin, on);
    await post(npo.id, admin, on);
    expect(await featured_of(npo.id)).toBe(fund.id);

    const off = { ...on, featured: "false" };
    await post(npo.id, admin, off);
    await post(npo.id, admin, off);
    expect(await featured_of(npo.id)).toBeNull();
  });

  it("unfeaturing one that is not featured leaves the featured one alone", async () => {
    const { npo, admin, supporter } = await setup();
    const a = await supporter(1);
    const b = await supporter(2);
    await post(npo.id, admin, {
      fund_id: a.id,
      intent: "feature",
      featured: "true",
    });

    await post(npo.id, admin, {
      fund_id: b.id,
      intent: "feature",
      featured: "false",
    });

    expect(await featured_of(npo.id)).toBe(a.id);
  });

  it("lets a featured campaign that has since ended be unfeatured", async () => {
    const { npo, admin, supporter } = await setup();
    const fund = await supporter(1);
    await post(npo.id, admin, {
      fund_id: fund.id,
      intent: "feature",
      featured: "true",
    });
    await db()
      .update(funds)
      .set({ expiration: PAST as any })
      .where(eq(funds.id, fund.id));

    await post(npo.id, admin, {
      fund_id: fund.id,
      intent: "feature",
      featured: "false",
    });

    expect(await featured_of(npo.id)).toBeNull();
  });

  it("refuses a draft campaign", async () => {
    const { npo, admin, supporter } = await setup();
    const draft = await supporter(1, { published: false });

    const res = await post(npo.id, admin, {
      fund_id: draft.id,
      intent: "feature",
      featured: "true",
    });

    expect(res.error).toMatch(/draft/);
    expect(await featured_of(npo.id)).toBeNull();
  });

  it("answers 400 to a star with no true/false state, changing nothing and not leaving", async () => {
    const { npo, admin, supporter } = await setup();
    const fund = await supporter(1);
    await post(npo.id, admin, {
      fund_id: fund.id,
      intent: "feature",
      featured: "true",
    });

    await expect(
      post(npo.id, admin, { feature_fund_id: fund.id })
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      post(npo.id, admin, { feature_fund_id: fund.id, featured: "maybe" })
    ).rejects.toMatchObject({ status: 400 });

    expect(await featured_of(npo.id)).toBe(fund.id);
    const [kept] = await db()
      .select()
      .from(fund_members)
      .where(
        and(eq(fund_members.fund_id, fund.id), eq(fund_members.npo_id, npo.id))
      );
    expect(kept?.npo_id).toBe(npo.id);
  });

  it("refuses a user who is not an admin of the nonprofit, changing nothing", async () => {
    const { npo, outsider, supporter } = await setup();
    const fund = await supporter(1);

    await expect(
      post(
        npo.id,
        { id: outsider.id, role: "user" },
        { feature_fund_id: fund.id, featured: "true" }
      )
    ).rejects.toMatchObject({ status: 403 });
    expect(await featured_of(npo.id)).toBeNull();
  });

  it("refuses an admin of another nonprofit", async () => {
    const { npo, other, supporter } = await setup();
    const fund = await supporter(1);
    const rival = await seed_user(db(), "rival@test.com");
    await db()
      .insert(user_npo_memberships)
      .values({ user_id: rival.id, npo_id: other.id });

    await expect(
      post(
        npo.id,
        { id: rival.id, role: "user" },
        { feature_fund_id: fund.id, featured: "true" }
      )
    ).rejects.toMatchObject({ status: 403 });
    expect(await featured_of(npo.id)).toBeNull();
  });

  it("refuses an ended campaign", async () => {
    const { npo, admin, supporter } = await setup();
    const ended = await supporter(1, { expiration: PAST });

    const res = await post(npo.id, admin, {
      fund_id: ended.id,
      intent: "feature",
      featured: "true",
    });

    expect(res.error).toMatch(/ended/);
    expect(await featured_of(npo.id)).toBeNull();
  });

  it("refuses a campaign that was closed early", async () => {
    const { npo, admin, supporter } = await setup();
    const closed = await supporter(1, { active: false });

    const res = await post(npo.id, admin, {
      fund_id: closed.id,
      intent: "feature",
      featured: "true",
    });

    expect(res.error).toMatch(/ended/);
    expect(await featured_of(npo.id)).toBeNull();
  });

  it("refuses a campaign the nonprofit is not part of", async () => {
    const { npo, other, admin, outsider } = await setup();
    const elsewhere = await seed_fund(db(), {
      id: "ffffffff-0009-0009-0009-000000000009",
      name: "Elsewhere",
      npo_owner: other.id,
      creator_id: outsider.id,
      members: [other.id],
    });

    const res = await post(npo.id, admin, {
      fund_id: elsewhere.id,
      intent: "feature",
      featured: "true",
    });

    expect(res.error).toMatch(/no longer part/);
    expect(await featured_of(npo.id)).toBeNull();
  });

  it("refuses a campaign the nonprofit runs itself", async () => {
    const { npo, admin, outsider } = await setup();
    const ours = await seed_fund(db(), {
      id: "ffffffff-0008-0008-0008-000000000008",
      name: "Ours",
      npo_owner: npo.id,
      creator_id: outsider.id,
      members: [npo.id],
    });

    const res = await post(npo.id, admin, {
      fund_id: ours.id,
      intent: "feature",
      featured: "true",
    });

    expect(res.error).toMatch(/supporter campaigns/);
    expect(await featured_of(npo.id)).toBeNull();
  });
});

describe("clearing the featured campaign", () => {
  it("clears it when the nonprofit leaves that campaign, and only for that nonprofit", async () => {
    const { npo, other, admin, supporter } = await setup();
    const fund = await supporter(1);
    await db()
      .update(npos)
      .set({ featured_fund_id: fund.id })
      .where(eq(npos.id, other.id));
    await post(npo.id, admin, {
      fund_id: fund.id,
      intent: "feature",
      featured: "true",
    });
    expect(await featured_of(npo.id)).toBe(fund.id);

    // no intent: the leave action
    await post(npo.id, admin, { fund_id: fund.id });

    expect(await featured_of(npo.id)).toBeNull();
    expect(await featured_of(other.id)).toBe(fund.id);
  });

  it("keeps the star when the nonprofit leaves a different campaign", async () => {
    const { npo, admin, supporter } = await setup();
    const a = await supporter(1);
    const b = await supporter(2);
    await post(npo.id, admin, {
      fund_id: a.id,
      intent: "feature",
      featured: "true",
    });

    await post(npo.id, admin, { fund_id: b.id });

    expect(await featured_of(npo.id)).toBe(a.id);
  });

  it("clears it when the campaign is removed", async () => {
    const { npo, admin, supporter } = await setup();
    const fund = await supporter(1);
    await post(npo.id, admin, {
      fund_id: fund.id,
      intent: "feature",
      featured: "true",
    });

    await db().delete(funds).where(eq(funds.id, fund.id));

    expect(await featured_of(npo.id)).toBeNull();
  });
});
