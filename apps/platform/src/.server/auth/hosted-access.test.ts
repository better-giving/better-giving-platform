import { createHash } from "node:crypto";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
/** who the admin api checks see signed in */
const current = vi.hoisted(() => ({ user: null as any }));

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
vi.mock("#/.server/auth", () => ({
  auth: { api: {} },
  get_session: vi.fn(async () => ({ user: current.user })),
  request_password_reset: vi.fn(),
  to_auth: vi.fn(() => new Response(null, { status: 302 })),
}));
// the sign-in page's loader, for where it lands a person
// the upload route's store; nothing leaves the machine
const blob_put = vi.hoisted(() => vi.fn());
vi.mock("@vercel/blob", () => ({ put: blob_put }));
vi.mock("#/.server/auth/login-link", () => ({
  check_email_url: vi.fn(() => "/check-email"),
  request_login_link: vi.fn(),
}));
vi.mock("#/.server/toast", () => ({ dataWithError: vi.fn() }));
vi.mock("#/errors/report", () => ({ report_error: vi.fn() }));
vi.mock("./auth", () => ({ auth: { api: { getSession: vi.fn() } } }));

import { eq } from "drizzle-orm";
import { RouterContextProvider } from "react-router";
import { verify_recipient } from "#/.server/wise-grant";
import { seed_npo, seed_user } from "#/__tests__/fixtures/funds";
import { doc_args } from "#/__tests__/fixtures/route-args";
import { loader as login_loader } from "#/routes/_app.login/route";
import { action as upload_action } from "#/routes/api.file-upload";
import {
  action as wise_action,
  loader as wise_loader,
} from "#/routes/api.wise.$";
import { site_user_id } from "@/site-pages";
import { put_members } from "$/partner/members";
import { is_npo_member } from "$/pg/queries/doc-holders";
import { npo_owned_by_regnum } from "$/pg/queries/npo";
import { npo_admin_member, npo_admins, user_npos } from "$/pg/queries/user";
import { user as user_table } from "$/pg/schema/auth";
import { hosted_sites } from "$/pg/schema/hosted-sites";
import { npos } from "$/pg/schema/npo";
import { partner_members } from "$/pg/schema/partner";
import { user_npo_memberships } from "$/pg/schema/user";
import { create_test_db } from "$/pg/test-utils/pglite";
import {
  consume_unlock,
  is_unlocked,
  send_code,
  verify_code,
} from "$/site-auth/bank-code";
import { create_site_session, SITE_SESSION_COOKIE } from "$/site-auth/session";
import { admin_checks } from "../utils";
import { npo_admin_mdlwr, user_ctx } from "./middleware";

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

beforeEach(async () => {
  current.user = null;
  const db = test_db.current!.db;
  await db.delete(partner_members);
  await db.delete(hosted_sites);
  await db.delete(user_npo_memberships);
  await db.delete(npos);
  await db.delete(user_table);
});

let n = 0;
const db = () => test_db.current!.db;

/** a nonprofit, hosted when `site` is true */
async function nonprofit(site: boolean) {
  const npo = await seed_npo(db(), {
    slug: `hope-${++n}`,
    registration_number: `EIN-HA${n}`,
  });
  if (site) {
    await db()
      .insert(hosted_sites)
      .values({ npo_id: npo.id, label: `hope-${n}`, state: "live" });
  }
  return npo;
}

async function person(email: string, verified = true, role = "user") {
  const u = await seed_user(db(), email);
  await db()
    .update(user_table)
    .set({ emailVerified: verified, role })
    .where(eq(user_table.id, u.id));
  return (
    await db().select().from(user_table).where(eq(user_table.id, u.id))
  )[0];
}

const hold = (user_id: string, npo_id: number) =>
  db().insert(user_npo_memberships).values({ user_id, npo_id });

/** the nonprofit admin middleware's answer: the status it throws, or 200 */
async function mdlwr(
  user: { id: string; role?: string | null },
  npo_id: number
) {
  const context = new RouterContextProvider();
  context.set(user_ctx, user as never);
  try {
    await npo_admin_mdlwr(
      { params: { id: String(npo_id) }, context } as never,
      async () => undefined as never
    );
    return 200;
  } catch (e) {
    return (e as Response).status;
  }
}

/** the same rule through the admin api checks */
async function checks(npo_id: number) {
  const res = await admin_checks({
    request: new Request("https://app.test/api/x"),
    params: { id: String(npo_id) },
    url: new URL("https://app.test/api/x"),
  } as never).catch((e) => e);
  // anything but a response is a failure of the test, not an answer
  if (res instanceof Error) throw res;
  return res instanceof Response ? res.status : 200;
}

describe("a hosted nonprofit's member list", () => {
  it("lets a listed person with a verified email in", async () => {
    const npo = await nonprofit(true);
    const jane = await person("jane@hope.test");
    await put_members(db(), npo.id, 1, [
      { email: "jane@hope.test", money: true },
    ]);

    expect(await mdlwr(jane, npo.id)).toBe(200);
    expect(await npo_admin_member(jane.id, npo.id)).toBe(true);
    current.user = jane;
    expect(await checks(npo.id)).toBe(200);
  });

  it("keeps out a listed person whose money access is off, and lets them in when it is on", async () => {
    const npo = await nonprofit(true);
    const jane = await person("jane@hope.test");
    await put_members(db(), npo.id, 1, [
      { email: "jane@hope.test", money: false },
    ]);

    expect(await mdlwr(jane, npo.id)).toBe(403);
    expect(await user_npos(jane.id)).toEqual([]);
    expect((await npo_admins(npo.id)).map((a) => a.email)).toEqual([]);

    await put_members(db(), npo.id, 2, [
      { email: "jane@hope.test", money: true },
    ]);
    expect(await mdlwr(jane, npo.id)).toBe(200);
  });

  it("matches the email whatever its case", async () => {
    const npo = await nonprofit(true);
    const jane = await person("Jane@Hope.test");
    await put_members(db(), npo.id, 1, [
      { email: "jane@hope.test", money: true },
    ]);
    expect(await mdlwr(jane, npo.id)).toBe(200);
  });

  it("refuses the same email when it is not verified", async () => {
    const npo = await nonprofit(true);
    const jane = await person("jane@hope.test", false);
    await put_members(db(), npo.id, 1, [
      { email: "jane@hope.test", money: true },
    ]);

    expect(await mdlwr(jane, npo.id)).toBe(403);
    expect(await npo_admin_member(jane.id, npo.id)).toBe(false);
    expect(await user_npos(jane.id)).toEqual([]);
    current.user = jane;
    expect(await checks(npo.id)).toBe(403);
  });

  it("loses access on the next request once the list drops them", async () => {
    const npo = await nonprofit(true);
    const jane = await person("jane@hope.test");
    await put_members(db(), npo.id, 1, [
      { email: "jane@hope.test", money: true },
    ]);
    expect(await mdlwr(jane, npo.id)).toBe(200);

    await put_members(db(), npo.id, 2, [
      { email: "someone@hope.test", money: true },
    ]);

    expect(await mdlwr(jane, npo.id)).toBe(403);
    expect(await user_npos(jane.id)).toEqual([]);
  });

  it("is judged by the email the person has now", async () => {
    const npo = await nonprofit(true);
    const jane = await person("jane@hope.test");
    await put_members(db(), npo.id, 1, [
      { email: "jane@hope.test", money: true },
    ]);
    await db()
      .update(user_table)
      .set({ email: "jane@elsewhere.test" })
      .where(eq(user_table.id, jane.id));
    // the session's copy still says the old address
    expect(await mdlwr(jane, npo.id)).toBe(403);
  });

  it("before any list arrives, a membership row decides", async () => {
    const npo = await nonprofit(true);
    const member = await person("member@hope.test");
    const other = await person("other@hope.test");
    await hold(member.id, npo.id);

    expect(await mdlwr(member, npo.id)).toBe(200);
    expect(await mdlwr(other, npo.id)).toBe(403);
    expect((await user_npos(member.id)).map((x) => x.id)).toEqual([npo.id]);
  });

  it("once a list is stored, a membership row alone gets 403", async () => {
    const npo = await nonprofit(true);
    const member = await person("member@hope.test");
    await hold(member.id, npo.id);
    await put_members(db(), npo.id, 1, [
      { email: "jane@hope.test", money: true },
    ]);

    expect(await mdlwr(member, npo.id)).toBe(403);
    expect(await npo_admin_member(member.id, npo.id)).toBe(false);
    expect(await user_npos(member.id)).toEqual([]);
    current.user = member;
    expect(await checks(npo.id)).toBe(403);
  });

  it("an empty stored list is still the list: nobody gets in on a row", async () => {
    const npo = await nonprofit(true);
    const member = await person("member@hope.test");
    await hold(member.id, npo.id);
    await put_members(db(), npo.id, 1, []);
    expect(await mdlwr(member, npo.id)).toBe(403);
  });

  it("a listed person who also holds a row is one nonprofit, not two", async () => {
    const npo = await nonprofit(true);
    const jane = await person("jane@hope.test");
    await hold(jane.id, npo.id);
    await put_members(db(), npo.id, 1, [
      { email: "jane@hope.test", money: true },
    ]);

    expect(await user_npos(jane.id)).toEqual([{ id: npo.id }]);
  });
});

describe("what the list does not change", () => {
  it("a nonprofit with no site keeps going by membership rows, whatever a partner's list says", async () => {
    const npo = await nonprofit(false);
    const member = await person("member@plain.test");
    const listed = await person("listed@plain.test");
    await hold(member.id, npo.id);
    await put_members(db(), npo.id, 1, [
      { email: "listed@plain.test", money: true },
    ]);

    expect(await mdlwr(member, npo.id)).toBe(200);
    expect(await mdlwr(listed, npo.id)).toBe(403);
  });

  it("platform staff get in anywhere", async () => {
    const npo = await nonprofit(true);
    const staff = await person("staff@bg.test", true, "admin");
    await put_members(db(), npo.id, 1, [
      { email: "jane@hope.test", money: true },
    ]);
    expect(await mdlwr(staff, npo.id)).toBe(200);
  });
});

describe("the org switcher and the landing agree with the middleware", () => {
  it("a listed person's nonprofits are those the middleware lets them open", async () => {
    const hosted = await nonprofit(true);
    const hosted_removed = await nonprofit(true);
    const plain = await nonprofit(false);
    const jane = await person("jane@hope.test");
    await hold(jane.id, hosted_removed.id);
    await hold(jane.id, plain.id);
    await put_members(db(), hosted.id, 1, [
      { email: "jane@hope.test", money: true },
    ]);
    await put_members(db(), hosted_removed.id, 1, [
      { email: "other@hope.test", money: true },
    ]);

    const listed = (await user_npos(jane.id)).map((x) => x.id).sort();
    const opened: number[] = [];
    for (const id of [hosted.id, hosted_removed.id, plain.id]) {
      if ((await mdlwr(jane, id)) === 200) opened.push(id);
    }
    expect(listed).toEqual(opened.sort());
    expect(listed).toEqual([hosted.id, plain.id].sort());
  });
});

describe("the people a hosted nonprofit's mail and members page reach", () => {
  it("are the list's people with money access, with or without an account, not the membership rows", async () => {
    const npo = await nonprofit(true);
    const kept = await person("kept@hope.test");
    const dropped = await person("dropped@hope.test");
    await person("added@hope.test");
    await hold(kept.id, npo.id);
    await hold(dropped.id, npo.id);
    await put_members(db(), npo.id, 1, [
      { email: "kept@hope.test", money: true },
      { email: "added@hope.test", money: true },
      { email: "noaccount@hope.test", money: true },
      { email: "nomoney@hope.test", money: false },
    ]);

    const emails = (await npo_admins(npo.id)).map((a) => a.email).sort();

    expect(emails).toEqual([
      "added@hope.test",
      "kept@hope.test",
      "noaccount@hope.test",
    ]);
  });

  it("are the membership rows while no list is stored", async () => {
    const npo = await nonprofit(true);
    const member = await person("member@hope.test");
    await hold(member.id, npo.id);
    expect((await npo_admins(npo.id)).map((a) => a.email)).toEqual([
      "member@hope.test",
    ]);
  });
});

describe("the other places that ask whether a person may act for a nonprofit", () => {
  it("is_npo_member follows the list", async () => {
    const hosted = await nonprofit(true);
    const plain = await nonprofit(false);
    const jane = await person("jane@hope.test");
    await hold(jane.id, plain.id);
    await put_members(db(), hosted.id, 1, [
      { email: "jane@hope.test", money: true },
    ]);

    expect(await is_npo_member(jane.id, [hosted.id])).toBe(true);
    expect(await is_npo_member(jane.id, [plain.id])).toBe(true);
    await put_members(db(), hosted.id, 2, []);
    expect(await is_npo_member(jane.id, [hosted.id])).toBe(false);
  });
});

describe("ownership by registration number", () => {
  const owned = async (npo: { registration_number: string }) =>
    npo_owned_by_regnum(npo.registration_number, "United States");

  it("a nonprofit with membership rows is owned", async () => {
    const npo = await nonprofit(false);
    await hold((await person("m@x.test")).id, npo.id);
    expect((await owned(npo))?.id).toBe(npo.id);
  });

  it("a hosted nonprofit with a non-empty stored list is owned, with no rows at all", async () => {
    const npo = await nonprofit(true);
    expect(await owned(npo)).toBeUndefined();
    await put_members(db(), npo.id, 1, [
      { email: "jane@hope.test", money: true },
    ]);
    expect((await owned(npo))?.id).toBe(npo.id);
  });

  it("a list with nobody holding money access owns nothing; one with somebody does", async () => {
    const npo = await nonprofit(true);
    await put_members(db(), npo.id, 1, [
      { email: "a@hope.test", money: false },
    ]);
    expect(await owned(npo)).toBeUndefined();
    await put_members(db(), npo.id, 2, [
      { email: "a@hope.test", money: false },
      { email: "b@hope.test", money: true },
    ]);
    expect((await owned(npo))?.id).toBe(npo.id);
  });

  it("an empty list, or a list for a nonprofit with no site, owns nothing", async () => {
    const hosted = await nonprofit(true);
    const plain = await nonprofit(false);
    await put_members(db(), hosted.id, 1, []);
    await put_members(db(), plain.id, 1, [
      { email: "jane@x.test", money: true },
    ]);
    expect(await owned(hosted)).toBeUndefined();
    expect(await owned(plain)).toBeUndefined();
  });
});

/** where the sign-in page sends a signed-in person */
const landing = async (user: object) => {
  current.user = user;
  const res = (await login_loader(
    doc_args(new Request("https://app.test/login")) as never
  ).catch((e: unknown) => e)) as Response;
  return res.headers.get("location");
};

describe("an account signed in when the site sends them back", () => {
  const load = async (query: string) => {
    current.user = { id: "u-1", role: "user" };
    return login_loader(
      doc_args(new Request(`https://app.test/login${query}`)) as never
    );
  };

  it("sees the notice instead of being sent on", async () => {
    for (const q of [
      "?site_denied=no_money&site=lantern-street",
      "?site_error=failed",
    ]) {
      const res = await load(q);
      expect(typeof res).toBe("string");
    }
  });

  it("is still sent on when nothing was said", async () => {
    const res = (await load("")) as unknown;
    expect(res).toBeInstanceOf(Response);
  });
});

describe("where sign-in lands a person of a hosted nonprofit", () => {
  it("a listed person with no membership row goes to its dashboard", async () => {
    const npo = await nonprofit(true);
    const jane = await person("jane@hope.test");
    await put_members(db() as never, npo.id, 1, [
      { email: "jane@hope.test", money: true },
    ]);

    expect(await landing(jane)).toBe(`/admin/${npo.id}/dashboard`);
  });

  it("a person the list dropped goes to the marketplace, whatever row they hold", async () => {
    const npo = await nonprofit(true);
    const jane = await person("jane@hope.test");
    await hold(jane.id, npo.id);
    await put_members(db() as never, npo.id, 1, [
      { email: "someone@hope.test", money: true },
    ]);

    expect(await landing(jane)).toBe("/marketplace");
  });
});

describe("the routes a hosted site's pages call outside the admin layout", () => {
  const site_row = (token: string) =>
    createHash("sha256").update(token).digest("hex");

  /** a hosted nonprofit with one listed person signed in through it */
  async function member(money = true, email = "ada@hope.test") {
    const npo = await nonprofit(true);
    await put_members(db() as never, npo.id, 1, [{ email, money }]);
    const { token } = await create_site_session(db() as never, {
      npo_id: npo.id,
      email,
    });
    return {
      npo,
      cookie: `${SITE_SESSION_COOKIE}=${token}`,
      id: site_row(token),
    };
  }
  /** the emailed code, sent and then entered right */
  async function verify(session_id: string) {
    let code = "";
    await send_code(db() as never, {
      session_id,
      mail: async (c) => {
        code = c;
      },
    });
    expect(await verify_code(db() as never, { session_id, code })).toEqual({
      state: "ok",
    });
  }

  const wise = (
    path: string,
    init: {
      cookie?: string;
      method?: string;
      body?: string;
      /** the admin page the call is made from */
      referer?: string;
    } = {}
  ) => {
    const request = new Request(`https://app.test/api/wise/${path}`, {
      method: init.method ?? "GET",
      headers: {
        ...(init.cookie ? { cookie: init.cookie } : {}),
        ...(init.referer ? { referer: init.referer } : {}),
      },
      body: init.body,
    });
    const args = {
      request,
      url: new URL(request.url),
      params: { "*": path },
    } as never;
    return (
      init.method && init.method !== "GET"
        ? wise_action(args)
        : wise_loader(args)
    ) as Promise<Response>;
  };
  const wise_calls = () =>
    (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls;

  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ id: 4242, answered: true }))
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  describe("the Wise proxy behind the bank form", () => {
    it("refuses a caller with no session at all, as it always did", async () => {
      expect((await wise("v1/currencies")).status).toBe(401);
      expect(wise_calls()).toHaveLength(0);
    });

    it("refuses a site session until its emailed code is verified", async () => {
      const m = await member();
      const res = await wise("v1/currencies", { cookie: m.cookie });
      expect(res.status).toBe(403);
      expect(wise_calls()).toHaveLength(0);
    });

    it("answers a site session once its code is verified, and leaves the code unspent", async () => {
      const m = await member();
      await verify(m.id);

      const res = await wise("v1/currencies", { cookie: m.cookie });

      expect(res.status).toBe(200);
      expect(wise_calls()).toHaveLength(1);
      expect(String(wise_calls()[0][0])).toMatch(/\/v1\/currencies$/);
      // the banking post is what spends it
      expect(await is_unlocked(db() as never, m.id)).toBe(true);
    });

    it("keeps its own list of what it forwards for a site session too", async () => {
      const m = await member();
      await verify(m.id);
      const res = await wise("v1/profiles", { cookie: m.cookie });
      expect(res.status).toBe(403);
      expect(wise_calls()).toHaveLength(0);
    });

    it("hands a created recipient a grant that is the site session's own", async () => {
      const m = await member();
      await verify(m.id);

      const res = await wise("v1/accounts", {
        cookie: m.cookie,
        method: "POST",
        body: "{}",
      });

      const json = await res.json();
      const as_site = site_user_id({ id: m.id });
      expect(await verify_recipient(as_site, 4242, json.bg_grant)).toBe(true);
      expect(await verify_recipient("someone-else", 4242, json.bg_grant)).toBe(
        false
      );
    });

    it("refuses a member whose Money access is off, even with a verified code", async () => {
      const m = await member();
      await verify(m.id);
      await put_members(db() as never, m.npo.id, 2, [
        { email: "ada@hope.test", money: false },
      ]);

      const res = await wise("v1/currencies", { cookie: m.cookie });

      expect(res.status).toBe(401);
      expect(wise_calls()).toHaveLength(0);
    });

    it("refuses another session of the same person whose own code is not verified", async () => {
      const first = await member();
      await verify(first.id);
      // the same email, signed in through another hosted nonprofit
      const other = await member(true, "ada@hope.test");

      const res = await wise("v1/currencies", { cookie: other.cookie });

      expect(res.status).toBe(403);
      expect(wise_calls()).toHaveLength(0);
    });

    it("refuses a site session once its site is no longer live", async () => {
      const m = await member();
      await verify(m.id);
      await db()
        .update(hosted_sites)
        .set({ state: "paused" })
        .where(eq(hosted_sites.npo_id, m.npo.id));

      expect((await wise("v1/currencies", { cookie: m.cookie })).status).toBe(
        401
      );
    });

    it("refuses a site session whose code has been spent by the banking post", async () => {
      const m = await member();
      await verify(m.id);
      expect(await consume_unlock(db() as never, m.id)).toBe(true);

      expect((await wise("v1/currencies", { cookie: m.cookie })).status).toBe(
        403
      );
      expect(wise_calls()).toHaveLength(0);
    });

    it("goes by the site session when an account that does not reach the nonprofit is signed in beside it", async () => {
      const m = await member();
      current.user = { id: "u-donor", email: "donor@x.test", role: "user" };

      // the layout reads this person as the site session, so the form does too
      expect((await wise("v1/currencies", { cookie: m.cookie })).status).toBe(
        403
      );
      await verify(m.id);
      expect((await wise("v1/currencies", { cookie: m.cookie })).status).toBe(
        200
      );
    });

    it("goes by the account when it reaches the nonprofit, whatever site cookie it carries", async () => {
      const m = await member();
      // a hosted nonprofit is reached by its stored list, so the account is on it
      const admin = await person("boss@hope.test");
      await put_members(db() as never, m.npo.id, 2, [
        { email: "ada@hope.test", money: true },
        { email: "boss@hope.test", money: true },
      ]);
      current.user = admin;

      // no code verified, and still answered: the account is acting
      expect((await wise("v1/currencies", { cookie: m.cookie })).status).toBe(
        200
      );
    });

    it("goes by the account on a page of a nonprofit it reaches, though the site cookie is for another", async () => {
      const m = await member();
      const other = await nonprofit(true);
      const boss = await person("boss@other.test");
      await put_members(db() as never, other.id, 1, [
        { email: "boss@other.test", money: true },
      ]);
      current.user = boss;
      const page = `https://app.test/admin/${other.id}/banking/new`;

      // the page is the other nonprofit's, and the account reaches it
      expect(
        (await wise("v1/currencies", { cookie: m.cookie, referer: page }))
          .status
      ).toBe(200);
      // from the site's own page the site session is who is acting
      expect(
        (
          await wise("v1/currencies", {
            cookie: m.cookie,
            referer: `https://app.test/admin/${m.npo.id}/banking/new`,
          })
        ).status
      ).toBe(403);
    });

    it("goes by the account for staff, whatever site cookie it carries", async () => {
      const m = await member();
      current.user = { id: "u-staff", email: "s@x.test", role: "admin" };
      expect((await wise("v1/currencies", { cookie: m.cookie })).status).toBe(
        200
      );
    });

    it("goes by the account on a page that is not an admin page, such as the referral payout", async () => {
      const m = await member();
      const donor = { id: "u-donor", email: "donor@x.test", role: "user" };
      current.user = donor;

      // no code verified, and answered: the site has no part in that page
      expect(
        (
          await wise("v1/currencies", {
            cookie: m.cookie,
            referer: "https://app.test/dashboard/referrals/payout",
          })
        ).status
      ).toBe(200);
    });

    it("ignores a referer from another site", async () => {
      const m = await member();
      const other = await nonprofit(true);
      const boss = await person("boss@other.test");
      await put_members(db() as never, other.id, 1, [
        { email: "boss@other.test", money: true },
      ]);
      current.user = boss;
      const res = await wise("v1/currencies", {
        cookie: m.cookie,
        referer: `https://elsewhere.test/admin/${other.id}/banking/new`,
      });
      // no page to go by: the site session's own nonprofit stands in
      expect(res.status).toBe(403);
    });

    it("leaves an account session as it was: no code, no site lookup", async () => {
      current.user = { id: "u-acct", email: "acct@hope.test", role: "user" };
      const res = await wise("v1/currencies");
      expect(res.status).toBe(200);
      expect(wise_calls()).toHaveLength(1);
    });
  });

  describe("the bank statement upload", () => {
    const pdf = () => new Blob(["%PDF-1.7\n"], { type: "application/pdf" });
    const upload = (cookie: string | undefined, kind = "document") => {
      const request = new Request(
        `https://app.test/api/file-upload?kind=${kind}&filename=statement.pdf`,
        {
          method: "POST",
          headers: cookie ? { cookie } : {},
          body: pdf(),
        }
      );
      return upload_action({
        request,
        url: new URL(request.url),
        params: {},
      } as never) as Promise<Response | { data: { url: string } }>;
    };
    const status_of = (r: unknown) => (r instanceof Response ? r.status : 200);

    beforeEach(() => {
      blob_put.mockReset();
      blob_put.mockResolvedValue({
        url: "https://blob.test/docs/x/statement.pdf",
      });
    });

    it("refuses a caller with no session", async () => {
      expect(status_of(await upload(undefined))).toBe(401);
      expect(blob_put).not.toHaveBeenCalled();
    });

    it("refuses a site session until its code is verified", async () => {
      const m = await member();
      expect(status_of(await upload(m.cookie))).toBe(403);
      expect(blob_put).not.toHaveBeenCalled();
    });

    it("files a verified site session's document in its own folder, so its bank post can name it", async () => {
      const m = await member();
      await verify(m.id);

      expect(status_of(await upload(m.cookie))).toBe(200);

      const [path] = blob_put.mock.calls[0];
      expect(path.startsWith(`docs/${site_user_id({ id: m.id })}/`)).toBe(true);
      expect(await is_unlocked(db() as never, m.id)).toBe(true);
    });

    it("files under the site session when an account that does not reach the nonprofit is signed in beside it", async () => {
      const m = await member();
      await verify(m.id);
      current.user = { id: "u-donor", email: "donor@x.test", role: "user" };

      expect(status_of(await upload(m.cookie))).toBe(200);

      const [path] = blob_put.mock.calls[0];
      expect(path.startsWith(`docs/${site_user_id({ id: m.id })}/`)).toBe(true);
    });

    it("gives a site session no way into the public image store", async () => {
      const m = await member();
      await verify(m.id);
      expect(status_of(await upload(m.cookie, "image"))).toBe(403);
      expect(blob_put).not.toHaveBeenCalled();
    });

    it("refuses a member whose Money access is off", async () => {
      const m = await member();
      await verify(m.id);
      await put_members(db() as never, m.npo.id, 2, [
        { email: "ada@hope.test", money: false },
      ]);
      expect(status_of(await upload(m.cookie))).toBe(401);
    });

    it("leaves an account session as it was", async () => {
      current.user = { id: "u-acct", email: "acct@hope.test", role: "user" };
      expect(status_of(await upload(undefined))).toBe(200);
      expect(blob_put.mock.calls[0][0].startsWith("docs/u-acct/")).toBe(true);
    });
  });

  describe("the investments chart's data", () => {
    const check = async (
      cookie: string | undefined,
      npo_id: number,
      site = true
    ) => {
      const request = new Request(
        `https://app.test/api/npo/${npo_id}/sf-metrics`,
        {
          headers: cookie ? { cookie } : {},
        }
      );
      const res = await admin_checks(
        {
          request,
          params: { id: String(npo_id) },
          url: new URL(request.url),
        } as never,
        site ? { site: true } : undefined
      );
      return res instanceof Response ? res.status : (res as { id: number });
    };

    it("lets a site session read its own nonprofit's", async () => {
      const m = await member();
      expect(await check(m.cookie, m.npo.id)).toMatchObject({
        id: m.npo.id,
        is_admin: false,
        email: "ada@hope.test",
      });
    });

    it("refuses it another nonprofit's", async () => {
      const m = await member();
      const other = await nonprofit(true);
      expect(await check(m.cookie, other.id)).toBe(403);
    });

    it("refuses a member whose Money access is off, and a route that did not opt in", async () => {
      const m = await member();
      // sent to sign in, as any route that did not opt in always did
      expect(await check(m.cookie, m.npo.id, false)).toBe(302);
      await put_members(db() as never, m.npo.id, 2, [
        { email: "ada@hope.test", money: false },
      ]);
      expect(await check(m.cookie, m.npo.id)).toBe(302);
    });

    it("reads an account beside it as the site session when the account does not reach the nonprofit", async () => {
      const m = await member();
      current.user = { id: "u-donor", email: "donor@x.test", role: "user" };
      expect(await check(m.cookie, m.npo.id)).toMatchObject({
        id: m.npo.id,
        email: "ada@hope.test",
      });
    });
  });
});
