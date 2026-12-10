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
import { bapp_delete_guarded, bapp_set_default } from "$/pg/queries/banking";
import { is_list_governed } from "$/pg/queries/npo-access";
import { user as user_table } from "$/pg/schema/auth";
import { banking_apps } from "$/pg/schema/banking";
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

  it("keeps a listed account to the allow-listed pages whatever state the site is in", async () => {
    const u = await seed_user(db(), "ada@lantern.test");
    await db()
      .update(user_table)
      .set({ emailVerified: true })
      .where(eq(user_table.id, u.id));
    account.session = {
      user: { id: u.id, role: "user", email: "ada@lantern.test" },
    };
    for (const state of ["paused", "failed", "creating"] as const) {
      await db()
        .update(hosted_sites)
        .set({ state, ready_at: null })
        .where(eq(hosted_sites.npo_id, hosted.id));
      expect(
        await layout(`/admin/${hosted.id}/members`, hosted.id),
        state
      ).toMatchObject({
        ok: false,
        status: 302,
        location: `/admin/${hosted.id}/dashboard`,
      });
      expect((await layout(`/admin/${hosted.id}/savings`, hosted.id)).ok).toBe(
        true
      );
    }
  });

  it("a hosted nonprofit whose site has sent no list keeps the full admin for a membership account", async () => {
    await db().delete(partner_members);
    const u = await seed_user(db(), "m@lantern.test");
    await db()
      .insert(user_npo_memberships)
      .values({ user_id: u.id, npo_id: hosted.id });
    account.session = {
      user: { id: u.id, role: "user", email: "m@lantern.test" },
    };
    expect((await layout(`/admin/${hosted.id}/members`, hosted.id)).ok).toBe(
      true
    );
  });
});

describe("the bank code on a site session", () => {
  const post = (
    path: string,
    id: number,
    cookie: string,
    kind: "json" | "form"
  ) => {
    const context = new RouterContextProvider();
    const url = new URL(`https://app.test${path}`);
    const request = new Request(url, {
      method: "POST",
      headers: {
        cookie,
        "content-type":
          kind === "json"
            ? "application/json"
            : "application/x-www-form-urlencoded",
      },
      body: kind === "json" ? "{}" : "intent=send",
    });
    return admin_layout_mdlwr(
      { request, params: { id: String(id) }, context, url } as never,
      async () => undefined as never
    )
      .then(() => 200)
      .catch((e: Response) => e.status);
  };

  const unlock = async (cookie: string) => {
    const { token_of } = await import("$/site-auth/session");
    const { createHash } = await import("node:crypto");
    const session_id = createHash("sha256")
      .update(token_of(new Request("https://x", { headers: { cookie } }))!)
      .digest("hex");
    const { send_code, verify_code } = await import("$/site-auth/bank-code");
    let code = "";
    await send_code(db() as never, {
      session_id,
      mail: async (c) => {
        code = c;
      },
    });
    await verify_code(db() as never, { session_id, code });
    return session_id;
  };

  it("refuses a bank change with no code, and every banking post but the code step's own", async () => {
    const cookie = await site_cookie();
    expect(
      await post(`/admin/${hosted.id}/banking/new`, hosted.id, cookie, "json")
    ).toBe(403);
    expect(
      await post(
        `/admin/${hosted.id}/banking/abc/delete`,
        hosted.id,
        cookie,
        "form"
      )
    ).toBe(403);
    expect(
      await post(`/admin/${hosted.id}/banking/abc`, hosted.id, cookie, "json")
    ).toBe(403);
    // the code step's own form post goes through
    expect(
      await post(`/admin/${hosted.id}/banking/new`, hosted.id, cookie, "form")
    ).toBe(200);
  });

  it("lets exactly one change through after the code is entered", async () => {
    const cookie = await site_cookie();
    await unlock(cookie);
    // every banking post but the one that files a new account spends the code
    // here
    expect(
      await post(`/admin/${hosted.id}/banking/abc`, hosted.id, cookie, "json")
    ).toBe(200);
    expect(
      await post(`/admin/${hosted.id}/banking/abc`, hosted.id, cookie, "json")
    ).toBe(403);
  });

  it("lets the post that files a new account through on a verified code and leaves it unspent: the save spends it", async () => {
    const cookie = await site_cookie();
    const session_id = await unlock(cookie);
    const { is_unlocked } = await import("$/site-auth/bank-code");

    for (let i = 0; i < 2; i++) {
      expect(
        await post(`/admin/${hosted.id}/banking/new`, hosted.id, cookie, "json")
      ).toBe(200);
    }
    expect(await is_unlocked(db() as never, session_id)).toBe(true);
  });

  describe("a bank account's own Set Default and Delete", () => {
    const BANK = "30000001";
    const sid_of = async (cookie: string) => {
      const { createHash } = await import("node:crypto");
      return createHash("sha256")
        .update(cookie.slice(cookie.indexOf("=") + 1))
        .digest("hex");
    };
    const bank_row = (npo_id: number, status: string) => ({
      id: BANK,
      npo_id,
      bank_summary: "USD account ending in 1234",
      bank_statement_url: "https://x/y.pdf",
      rejection_reason: "",
      status: status as "approved",
      date_created: new Date().toISOString(),
    });
    const set_status = (status: string) =>
      db()
        .update(banking_apps)
        .set({ status: status as "default" })
        .where(eq(banking_apps.id, BANK));
    /** the layout on one of the two posts, with what the action does as `next` */
    const send = async (
      kind: "default" | "delete",
      cookie: string,
      next: () => Promise<Response>
    ) => {
      const context = new RouterContextProvider();
      const path =
        kind === "delete"
          ? `/admin/${hosted.id}/banking/${BANK}/delete`
          : `/admin/${hosted.id}/banking/${BANK}`;
      const url = new URL(`https://app.test${path}`);
      const request = new Request(url, {
        method: kind === "delete" ? "DELETE" : "POST",
        headers: { cookie },
      });
      const next_fn = vi.fn(next);
      try {
        const res = await admin_layout_mdlwr(
          { request, params: { id: String(hosted.id) }, context, url } as never,
          next_fn as never
        );
        return { ok: true as const, res, calls: next_fn.mock.calls.length };
      } catch (e) {
        const res = e as Response;
        return {
          ok: false as const,
          status: res.status,
          location: res.headers?.get("location"),
          calls: next_fn.mock.calls.length,
        };
      }
    };
    const unlocked = async (session_id: string) =>
      (await import("$/site-auth/bank-code")).is_unlocked(
        db() as never,
        session_id
      );

    it("with no code verified, sends the person through the code step carrying what they were doing, and runs nothing", async () => {
      const cookie = await site_cookie();
      const sid = await sid_of(cookie);
      await db().insert(banking_apps).values(bank_row(hosted.id, "approved"));
      const { read_finish } = await import("$/site-auth/bank-code");

      for (const kind of ["default", "delete"] as const) {
        const r = await send(kind, cookie, async () => new Response("ok"));
        if (r.ok) throw new Error("it ran");
        expect(r.status).toBe(302);
        expect(r.calls).toBe(0);
        const finish = new URL(r.location!, "https://app.test").searchParams;
        expect(r.location).toContain(`/admin/${hosted.id}/banking/new?finish=`);
        expect(read_finish(sid, finish.get("finish"))).toBe(`${kind}:${BANK}`);
        // another session's, or a made-up one, finishes nothing
        expect(read_finish("someone-else", finish.get("finish"))).toBeNull();
      }
    });

    it("with the code, a Set Default that changes the account spends it; one that is refused, or changes nothing, gives it back", async () => {
      const cookie = await site_cookie();
      const sid = await unlock(cookie);
      await db().insert(banking_apps).values(bank_row(hosted.id, "approved"));

      // refused: the account is not approved, so nothing changes
      await set_status("under-review");
      expect(
        (await send("default", cookie, async () => new Response("no"))).ok
      ).toBe(true);
      expect(await unlocked(sid)).toBe(true);

      // already the default: a no-op costs nothing
      await set_status("default");
      await send("default", cookie, async () => new Response("same"));
      expect(await unlocked(sid)).toBe(true);

      // it lands
      await set_status("approved");
      const r = await send("default", cookie, async () => {
        await bapp_set_default(BANK, hosted.id);
        return new Response("done");
      });
      expect(r.ok).toBe(true);
      expect(await unlocked(sid)).toBe(false);
      // and the next one is sent to the code step again
      const again = await send("default", cookie, async () => new Response());
      expect(again.ok).toBe(false);
    });

    it("a Delete that removes the account spends it; one that does not gives it back; one that throws gives it back and fails", async () => {
      const cookie = await site_cookie();
      const sid = await unlock(cookie);
      await db().insert(banking_apps).values(bank_row(hosted.id, "approved"));

      await send("delete", cookie, async () => new Response("kept"));
      expect(await unlocked(sid)).toBe(true);

      const r = await send("delete", cookie, async () => {
        throw new Error("boom");
      });
      expect(r.ok).toBe(false);
      expect(await unlocked(sid)).toBe(true);

      await send("delete", cookie, async () => {
        await bapp_delete_guarded(BANK, hosted.id);
        return new Response("gone");
      });
      expect(await unlocked(sid)).toBe(false);
    });

    it("a Set Default that lands and then throws (the team notice) keeps the code spent", async () => {
      const cookie = await site_cookie();
      const sid = await unlock(cookie);
      await db().insert(banking_apps).values(bank_row(hosted.id, "approved"));

      const r = await send("default", cookie, async () => {
        await bapp_set_default(BANK, hosted.id);
        throw new Error("notice failed");
      });
      expect(r.ok).toBe(false);
      expect(await unlocked(sid)).toBe(false);
    });

    it("a Set Default that lands keeps the code spent even when a teammate changes the default while it waits", async () => {
      const cookie = await site_cookie();
      const sid = await unlock(cookie);
      await db().insert(banking_apps).values(bank_row(hosted.id, "approved"));
      await db()
        .insert(banking_apps)
        .values({ ...bank_row(hosted.id, "approved"), id: "30000002" });

      await send("default", cookie, async () => {
        await bapp_set_default(BANK, hosted.id);
        // the notice is still being queued when the other account takes over
        await bapp_set_default("30000002", hosted.id);
        return new Response("done");
      });

      const [first] = await db()
        .select()
        .from(banking_apps)
        .where(eq(banking_apps.id, BANK));
      expect(first.status).toBe("approved");
      expect(await unlocked(sid)).toBe(false);
    });

    it("never counts a change to another nonprofit's account: the code comes back", async () => {
      const cookie = await site_cookie();
      const sid = await unlock(cookie);
      await db().insert(banking_apps).values(bank_row(other.id, "approved"));

      await send("default", cookie, async () => {
        // the action is scoped to the page's nonprofit, so it finds nothing
        await bapp_set_default(BANK, hosted.id);
        return new Response("done");
      });

      expect(await unlocked(sid)).toBe(true);
    });
  });

  it("does not gate reading the banking pages or any other post", async () => {
    const cookie = await site_cookie();
    expect(
      (await layout(`/admin/${hosted.id}/banking`, hosted.id, cookie)).ok
    ).toBe(true);
    expect(
      await post(
        `/admin/${hosted.id}/savings/deposit`,
        hosted.id,
        cookie,
        "json"
      )
    ).toBe(200);
  });

  it("does not ask a Better Giving account for a code", async () => {
    const u = await seed_user(db(), "ada@lantern.test");
    await db()
      .update(user_table)
      .set({ emailVerified: true })
      .where(eq(user_table.id, u.id));
    account.session = {
      user: { id: u.id, role: "user", email: "ada@lantern.test" },
    };
    expect(
      await post(`/admin/${hosted.id}/banking/new`, hosted.id, "", "json")
    ).toBe(200);
  });
});

describe("whether the stored list governs a nonprofit", () => {
  const governed = (npo_id: number) => is_list_governed(db() as never, npo_id);

  it("does, whatever state the site is in", async () => {
    expect(await governed(hosted.id)).toBe(true);
    for (const state of ["paused", "failed", "creating"] as const) {
      await db()
        .update(hosted_sites)
        .set({ state, ready_at: null })
        .where(eq(hosted_sites.npo_id, hosted.id));
      expect(await governed(hosted.id), state).toBe(true);
    }
  });

  it("does with a stored list that is empty", async () => {
    await put_members(db() as never, hosted.id, 2, []);
    expect(await governed(hosted.id)).toBe(true);
  });

  it("does not for a hosted site that has sent no list", async () => {
    expect(await governed(other.id)).toBe(false);
  });

  it("does not for a nonprofit with no hosted site, nor for a list with no site", async () => {
    const plain = await seed_npo(db(), {
      slug: "plain",
      registration_number: "EIN-P",
    });
    expect(await governed(plain.id)).toBe(false);
    await db().delete(hosted_sites).where(eq(hosted_sites.npo_id, hosted.id));
    expect(await governed(hosted.id)).toBe(false);
  });
});
