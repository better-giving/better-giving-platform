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
import { site_domain } from "$/env";
import { opened_site_label } from "$/pg/queries/npo-access";
import { user as user_table } from "$/pg/schema/auth";
import { hosted_sites } from "$/pg/schema/hosted-sites";
import { npos } from "$/pg/schema/npo";
import { partner_members } from "$/pg/schema/partner";
import { registrations } from "$/pg/schema/registration";
import { user_npo_memberships } from "$/pg/schema/user";
import { create_test_db } from "$/pg/test-utils/pglite";
import { admin_ctx, admin_layout_mdlwr, user_ctx } from "./middleware";

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

const db = () => test_db.current!.db;
let hosted: { id: number };
const SITE = `https://lantern-street.${site_domain}`;

beforeEach(async () => {
  account.session = null;
  await db().delete(registrations);
  await db().delete(partner_members);
  await db().delete(hosted_sites);
  await db().delete(user_npo_memberships);
  await db().delete(npos);
  await db().delete(user_table);
  hosted = await seed_npo(db(), {
    slug: "lantern",
    registration_number: "EIN-A",
  });
  await db().insert(hosted_sites).values({
    npo_id: hosted.id,
    label: "lantern-street",
    state: "live",
    ready_at: new Date().toISOString(),
    opened_at: new Date().toISOString(),
  });
});

/** what the layout does with a request: the context it set, a redirect's
 * location, or a thrown status */
async function layout(path: string, id: number) {
  const context = new RouterContextProvider();
  const url = new URL(`https://app.test${path}`);
  try {
    await admin_layout_mdlwr(
      {
        request: new Request(url),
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

/** a member account of `npo_id`, signed in */
async function member(npo_id: number, email: string) {
  const u = await seed_user(db(), email);
  await db().insert(user_npo_memberships).values({ user_id: u.id, npo_id });
  account.session = { user: { id: u.id, role: "user", email } };
  return u;
}

describe("a nonprofit whose hosted site has opened", () => {
  it("sends its members from every admin url to the site", async () => {
    await member(hosted.id, "ada@lantern.test");
    for (const p of ["dashboard", "members", "banking", "savings"]) {
      expect(
        await layout(`/admin/${hosted.id}/${p}`, hosted.id),
        p
      ).toMatchObject({
        ok: false,
        status: 302,
        location: SITE,
      });
    }
  });

  it("sends an account that is not on its team to the site too, never into admin", async () => {
    const u = await seed_user(db(), "donor@else.test");
    account.session = { user: { id: u.id, role: "user", email: u.email } };
    expect(
      await layout(`/admin/${hosted.id}/dashboard`, hosted.id)
    ).toMatchObject({
      ok: false,
      status: 302,
      location: SITE,
    });
  });

  it("still sends them to the site while it is paused or being repaired", async () => {
    await member(hosted.id, "ada@lantern.test");
    for (const state of ["paused", "failed", "creating"] as const) {
      await db()
        .update(hosted_sites)
        .set({ state, ready_at: null })
        .where(eq(hosted_sites.npo_id, hosted.id));
      expect(
        await layout(`/admin/${hosted.id}/dashboard`, hosted.id),
        state
      ).toMatchObject({
        ok: false,
        status: 302,
        location: SITE,
      });
    }
  });

  it("keeps platform staff in the full admin", async () => {
    account.session = {
      user: { id: "staff-1", role: "admin", email: "s@bg.test" },
    };
    const r = await layout(`/admin/${hosted.id}/members`, hosted.id);
    if (!r.ok) throw new Error(`staff denied: ${r.status} ${r.location}`);
    expect(r.context.get(admin_ctx)).toBe(hosted.id);
    expect(r.context.get(user_ctx)).toMatchObject({ role: "admin" });
  });

  it("sends a signed-out visitor to sign in, not to the site", async () => {
    const r = await layout(`/admin/${hosted.id}/dashboard`, hosted.id);
    expect(r).toMatchObject({ ok: false, status: 302 });
    if (r.ok) throw new Error("let in");
    expect(new URL(r.location!).pathname).toBe("/signup");
  });
});

describe("a nonprofit whose hosted site has not opened yet", () => {
  beforeEach(async () => {
    await db()
      .update(hosted_sites)
      .set({
        from_application: true,
        state: "creating",
        ready_at: null,
        opened_at: null,
      })
      .where(eq(hosted_sites.npo_id, hosted.id));
    await db().insert(registrations).values({
      id: "reg-1",
      r_id: "ada@lantern.test",
      status: "03",
      status_approved_npo_id: hosted.id,
    });
  });

  it("sends its applicant back to the application in review", async () => {
    await member(hosted.id, "ada@lantern.test");
    for (const p of ["dashboard", "members", "banking"]) {
      expect(
        await layout(`/admin/${hosted.id}/${p}`, hosted.id),
        p
      ).toMatchObject({
        ok: false,
        status: 302,
        location: "/register/reg-1/5",
      });
    }
  });

  it("refuses everyone else", async () => {
    await member(hosted.id, "bo@lantern.test");
    expect(
      await layout(`/admin/${hosted.id}/dashboard`, hosted.id)
    ).toMatchObject({
      ok: false,
      status: 403,
    });
  });

  it("keeps platform staff in the full admin", async () => {
    account.session = {
      user: { id: "staff-1", role: "admin", email: "s@bg.test" },
    };
    expect((await layout(`/admin/${hosted.id}/members`, hosted.id)).ok).toBe(
      true
    );
  });
});

describe("a hosted nonprofit not from an application that has not opened yet", () => {
  const LISTED = "ada@lantern.test";
  beforeEach(async () => {
    await db()
      .update(hosted_sites)
      .set({
        from_application: false,
        state: "creating",
        ready_at: null,
        opened_at: null,
      })
      .where(eq(hosted_sites.npo_id, hosted.id));
    await db()
      .insert(partner_members)
      .values({
        npo_id: hosted.id,
        version: 1,
        emails: [LISTED],
        members: [{ email: LISTED, permissions: ["money"] }],
      });
  });

  it("lets a member on its site's list into the admin", async () => {
    const u = await seed_user(db(), LISTED);
    await db()
      .update(user_table)
      .set({ emailVerified: true })
      .where(eq(user_table.id, u.id));
    account.session = { user: { id: u.id, role: "user", email: LISTED } };
    const r = await layout(`/admin/${hosted.id}/dashboard`, hosted.id);
    if (!r.ok) throw new Error(`member denied: ${r.status} ${r.location}`);
    expect(r.context.get(admin_ctx)).toBe(hosted.id);
  });

  it("refuses an account the list does not name, even with a membership row", async () => {
    // verified, so the list is the only thing that can refuse it
    const bo = await member(hosted.id, "bo@lantern.test");
    await db()
      .update(user_table)
      .set({ emailVerified: true })
      .where(eq(user_table.id, bo.id));
    expect(
      await layout(`/admin/${hosted.id}/dashboard`, hosted.id)
    ).toMatchObject({ ok: false, status: 403 });
  });
});

describe("a nonprofit with no hosted site", () => {
  let plain: { id: number };
  beforeEach(async () => {
    plain = await seed_npo(db(), {
      slug: "plain",
      registration_number: "EIN-P",
    });
  });

  it("keeps the full admin for its members", async () => {
    await member(plain.id, "m@plain.test");
    const r = await layout(`/admin/${plain.id}/members`, plain.id);
    if (!r.ok) throw new Error(`member denied: ${r.status} ${r.location}`);
    expect(r.context.get(admin_ctx)).toBe(plain.id);
  });

  it("refuses an account that is not on its team", async () => {
    await member(hosted.id, "ada@lantern.test");
    expect(
      await layout(`/admin/${plain.id}/dashboard`, plain.id)
    ).toMatchObject({
      ok: false,
      status: 403,
    });
  });

  it("keeps platform staff in the full admin", async () => {
    account.session = {
      user: { id: "staff-1", role: "admin", email: "s@bg.test" },
    };
    expect((await layout(`/admin/${plain.id}/members`, plain.id)).ok).toBe(
      true
    );
  });
});

describe("the label of a nonprofit's opened site", () => {
  it("is there once the site has opened, whatever state it is in now", async () => {
    expect(await opened_site_label(db() as never, hosted.id)).toBe(
      "lantern-street"
    );
    await db()
      .update(hosted_sites)
      .set({ state: "paused" })
      .where(eq(hosted_sites.npo_id, hosted.id));
    expect(await opened_site_label(db() as never, hosted.id)).toBe(
      "lantern-street"
    );
  });

  it("is null before the site opens, and for a nonprofit with no site", async () => {
    await db()
      .update(hosted_sites)
      .set({ opened_at: null })
      .where(eq(hosted_sites.npo_id, hosted.id));
    expect(await opened_site_label(db() as never, hosted.id)).toBeNull();
    expect(await opened_site_label(db() as never, hosted.id + 999)).toBeNull();
  });
});
