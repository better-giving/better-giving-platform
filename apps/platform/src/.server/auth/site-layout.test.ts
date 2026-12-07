import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
/** the Better Giving account session the mocked auth answers with */
const account = vi.hoisted(() => ({ session: null as any }));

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
vi.mock("./auth", () => ({
  auth: { api: { getSession: vi.fn(async () => account.session) } },
}));

import { eq } from "drizzle-orm";
import { RouterContextProvider } from "react-router";
import { seed_npo, seed_user } from "#/__tests__/fixtures/funds";
import { stored_client } from "$/hosting/platform-client";
import { put_members } from "$/partner/members";
import { user as user_table } from "$/pg/schema/auth";
import { hosted_sites, site_sessions } from "$/pg/schema/hosted-sites";
import { npos } from "$/pg/schema/npo";
import { partner_members } from "$/pg/schema/partner";
import { user_npo_memberships } from "$/pg/schema/user";
import { create_test_db } from "$/pg/test-utils/pglite";
import { create_site_session, SITE_SESSION_COOKIE } from "$/site-auth/session";
import {
  admin_ctx,
  admin_layout_mdlwr,
  auth_mdlwr,
  site_ctx,
  user_ctx,
} from "./middleware";

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

const db = () => test_db.current!.db;
let hosted: { id: number };
let other: { id: number };

beforeEach(async () => {
  account.session = null;
  await db().delete(site_sessions);
  await db().delete(partner_members);
  await db().delete(hosted_sites);
  await db().delete(user_npo_memberships);
  await db().delete(npos);
  await db().delete(user_table);
  hosted = await seed_npo(db(), {
    slug: "lantern",
    registration_number: "EIN-A",
  });
  other = await seed_npo(db(), { slug: "other", registration_number: "EIN-B" });
  for (const n of [hosted, other]) {
    await db()
      .insert(hosted_sites)
      .values({
        npo_id: n.id,
        label: n.id === hosted.id ? "lantern-street" : "other-site",
        state: "live",
        ready_at: new Date().toISOString(),
        ...stored_client({ client_id: `c${n.id}`, client_secret: "s" }),
      });
  }
  await put_members(db() as never, hosted.id, 1, [
    { email: "ada@lantern.test", money: true },
  ]);
});

/** what the layout does with a request: the context it set, a redirect's
 * location, or a thrown status */
async function layout(path: string, id: number, cookie?: string) {
  const context = new RouterContextProvider();
  const url = new URL(`https://app.test${path}`);
  try {
    await admin_layout_mdlwr(
      {
        request: new Request(url, { headers: cookie ? { cookie } : {} }),
        params: { id: String(id) },
        context,
        url,
      } as never,
      async () => undefined as never
    );
    return { ok: true as const, context };
  } catch (e) {
    const res = e as Response;
    return {
      ok: false as const,
      status: res.status,
      location: res.headers?.get("location"),
    };
  }
}

async function site_cookie(npo_id = hosted.id, email = "ada@lantern.test") {
  const { token } = await create_site_session(db() as never, { npo_id, email });
  return `${SITE_SESSION_COOKIE}=${token}`;
}

describe("a person signed in through the site", () => {
  it("opens its allow-listed pages and reaches only its own nonprofit", async () => {
    const cookie = await site_cookie();
    for (const p of [
      "dashboard",
      "dashboard/payouts",
      "savings",
      "investments",
      "banking",
      "referrals",
    ]) {
      const r = await layout(`/admin/${hosted.id}/${p}`, hosted.id, cookie);
      expect(r.ok, p).toBe(true);
    }
    const r = await layout(`/admin/${hosted.id}/dashboard`, hosted.id, cookie);
    if (!r.ok) throw new Error("denied");
    expect(r.context.get(admin_ctx)).toBe(hosted.id);
    expect(r.context.get(site_ctx)).toMatchObject({
      email: "ada@lantern.test",
    });
    expect(r.context.get(user_ctx)).toMatchObject({
      email: "ada@lantern.test",
    });
  });

  it("is sent to the landing from every other admin url, Members included", async () => {
    const cookie = await site_cookie();
    for (const p of [
      "members",
      "members/add",
      "campaigns",
      "donations",
      "forms",
      "settings",
      "edit-profile",
      "integrations",
      "",
    ]) {
      const r = await layout(`/admin/${hosted.id}/${p}`, hosted.id, cookie);
      expect(r, p).toMatchObject({
        ok: false,
        status: 302,
        location: `/admin/${hosted.id}/dashboard`,
      });
    }
  });

  it("is refused another nonprofit, whatever the page", async () => {
    const cookie = await site_cookie();
    const r = await layout(`/admin/${other.id}/dashboard`, other.id, cookie);
    expect(r).toMatchObject({ ok: false, status: 403 });
  });

  it("is refused once the list drops them or turns money access off", async () => {
    const cookie = await site_cookie();
    await put_members(db() as never, hosted.id, 2, [
      { email: "ada@lantern.test", money: false },
    ]);
    const r = await layout(`/admin/${hosted.id}/dashboard`, hosted.id, cookie);
    expect(r.ok).toBe(false);
  });

  it("is not shut out by a Better Giving account signed in beside it that cannot reach the nonprofit", async () => {
    const donor = await seed_user(db(), "donor@else.test");
    account.session = {
      user: { id: donor.id, role: "user", email: "donor@else.test" },
    };
    const cookie = await site_cookie();

    const r = await layout(`/admin/${hosted.id}/dashboard`, hosted.id, cookie);
    expect(r.ok).toBe(true);
    if (r.ok)
      expect(r.context.get(user_ctx)).toMatchObject({
        email: "ada@lantern.test",
      });
    // and the other nonprofit stays closed to both
    expect(
      await layout(`/admin/${other.id}/dashboard`, other.id, cookie)
    ).toMatchObject({
      ok: false,
      status: 403,
    });
    // a donor with no site session is refused, not sent to sign in again
    expect(
      await layout(`/admin/${hosted.id}/dashboard`, hosted.id)
    ).toMatchObject({
      ok: false,
      status: 403,
    });
  });

  it("with no cookie, or a made-up one, goes to sign in", async () => {
    for (const c of [undefined, `${SITE_SESSION_COOKIE}=nope`]) {
      const r = await layout(`/admin/${hosted.id}/dashboard`, hosted.id, c);
      expect(r).toMatchObject({ ok: false, status: 302 });
      expect((r as { location: string }).location).toContain("/signup");
    }
  });

  it("does not reach the donor pages, which ask for a Better Giving account", async () => {
    const cookie = await site_cookie();
    const context = new RouterContextProvider();
    const url = new URL("https://app.test/dashboard");
    await expect(
      auth_mdlwr(
        {
          request: new Request(url, { headers: { cookie } }),
          context,
          url,
        } as never,
        async () => undefined as never
      )
    ).rejects.toMatchObject({ status: 302 });
    expect(() => context.get(user_ctx)).toThrow();
  });
});

describe("a Better Giving account on a hosted nonprofit", () => {
  it("opens the allow-listed pages and every other url goes to the landing", async () => {
    const u = await seed_user(db(), "ada@lantern.test");
    await db()
      .update(user_table)
      .set({ emailVerified: true })
      .where(eq(user_table.id, u.id));
    account.session = {
      user: { id: u.id, role: "user", email: "ada@lantern.test" },
    };

    expect((await layout(`/admin/${hosted.id}/savings`, hosted.id)).ok).toBe(
      true
    );
    expect(
      await layout(`/admin/${hosted.id}/members`, hosted.id)
    ).toMatchObject({
      ok: false,
      status: 302,
      location: `/admin/${hosted.id}/dashboard`,
    });
  });

  it("is refused when the list does not name them with money access", async () => {
    const u = await seed_user(db(), "bo@lantern.test");
    await db()
      .update(user_table)
      .set({ emailVerified: true })
      .where(eq(user_table.id, u.id));
    account.session = {
      user: { id: u.id, role: "user", email: "bo@lantern.test" },
    };
    expect(
      await layout(`/admin/${hosted.id}/dashboard`, hosted.id)
    ).toMatchObject({
      ok: false,
      status: 403,
    });
  });

  it("platform staff keep every page", async () => {
    account.session = {
      user: { id: "staff-1", role: "admin", email: "s@bg.test" },
    };
    expect((await layout(`/admin/${hosted.id}/members`, hosted.id)).ok).toBe(
      true
    );
  });

  it("a nonprofit that is not hosted keeps every page", async () => {
    const plain = await seed_npo(db(), {
      slug: "plain",
      registration_number: "EIN-P",
    });
    const u = await seed_user(db(), "m@plain.test");
    await db()
      .insert(user_npo_memberships)
      .values({ user_id: u.id, npo_id: plain.id });
    account.session = {
      user: { id: u.id, role: "user", email: "m@plain.test" },
    };
    expect((await layout(`/admin/${plain.id}/members`, plain.id)).ok).toBe(
      true
    );
  });
});
