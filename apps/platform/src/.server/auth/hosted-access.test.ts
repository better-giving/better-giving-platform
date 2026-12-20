import { createHash } from "node:crypto";
import { render } from "react-email";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import {
  handle_banking_new_account,
  handle_banking_set_default,
  handle_banking_deleted,
} from "#/routes/api.q-handler.$event/handle-banking";
import { send_email_or_throw } from "$/email";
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
vi.mock("#/.server/auth", async () => ({
  ...(await import("$/auth/test-utils")).make_auth_mock({ user_ctx: true }),
  auth: { api: {} },
  get_session: vi.fn(async () => ({ user: current.user })),
  request_password_reset: vi.fn(),
  consume: (await import("#/.server/auth/rate-limit")).consume,
  to_auth: vi.fn(() => new Response(null, { status: 302 })),
}));
vi.mock("$/payouts/resend-returned", () => ({
  resend_returned: async () => ({ status: "none" }),
}));
vi.mock("$/email", () => ({
  send_email_or_throw: vi.fn(async () => {}),
  sender: "t <t@t.com>",
}));
vi.mock("$/kit/queue", () => ({
  enqueue: vi.fn(async () => {}),
  don_dist: vi.fn(),
}));
// the sign-in page's loader, for where it lands a person
// the upload route's store; nothing leaves the machine
const blob_put = vi.hoisted(() => vi.fn());
const blob_get = vi.hoisted(() => vi.fn());
vi.mock("$/blob-store", async (orig) => ({
  ...(await orig<typeof import("$/blob-store")>()),
  put_public: (...args: unknown[]) => blob_put(...args),
  put_private: (...args: unknown[]) => blob_put(...args),
  get_private: (...args: unknown[]) => blob_get(...args),
  del_public: vi.fn(),
}));
// stripe connect: the authorize url and the code exchange are faked, the rest is real
const stripe_token = vi.hoisted(() => vi.fn());
vi.mock("$/kit/stripe", () => ({
  stripe: {
    oauth: {
      authorizeUrl: vi.fn(
        (o: { state: string }) =>
          `https://connect.stripe.test/oauth?state=${encodeURIComponent(o.state)}`
      ),
      token: stripe_token,
    },
  },
}));
vi.mock("$/stripe-connect/sync", async (orig) => ({
  ...(await orig<typeof import("$/stripe-connect/sync")>()),
  sync_npo_account: vi.fn(async () => {}),
}));
vi.mock("$/env", async (orig) => {
  const env = await orig<typeof import("$/env")>();
  return {
    ...env,
    stripe: {
      ...env.stripe,
      connect_routing: true,
      connect_client_id: "ca_Test",
    },
  };
});
vi.mock("#/.server/auth/login-link", () => ({
  check_email_url: vi.fn(() => "/check-email"),
  request_login_link: vi.fn(),
}));
vi.mock("#/.server/toast", async () => {
  const { redirect } = await import("react-router");
  return {
    dataWithError: vi.fn(),
    redirectWithSuccess: vi.fn((url: string) => redirect(url)),
  };
});
vi.mock("#/errors/report", () => ({ report_error: vi.fn() }));
vi.mock("./auth", () => ({ auth: { api: { getSession: vi.fn() } } }));

import { eq } from "drizzle-orm";
import * as jose from "jose";
import { RouterContextProvider } from "react-router";
import { admin_ctx, user_ctx as mock_user_ctx, site_ctx } from "#/.server/auth";
import { verify_recipient } from "#/.server/wise-grant";
import { seed_npo, seed_user } from "#/__tests__/fixtures/funds";
import { doc_args } from "#/__tests__/fixtures/route-args";
import { loader as login_loader } from "#/routes/_app.login/route";
import { action as slug_action } from "#/routes/_app.login_.site/route";
import { action as bank_post } from "#/routes/admin.$id.banking.new/api";
import { loader as docs_loader } from "#/routes/api.docs";
import { action as upload_action } from "#/routes/api.file-upload";
import { loader as stripe_callback } from "#/routes/api.stripe-connect.callback/route";
import { loader as stripe_start } from "#/routes/api.stripe-connect.start/route";
import {
  action as wise_action,
  loader as wise_loader,
} from "#/routes/api.wise.$";
import { loader as site_start } from "#/routes/auth.site.$label";
import { loader as site_callback } from "#/routes/auth.site.callback";
import { is_site_page, landing_of, next_of, site_user_id } from "@/site-pages";
import { base_url } from "$/env";
import { stored_client } from "$/hosting/platform-client";
import { put_members } from "$/partner/members";
import { db as route_db } from "$/pg/db";
import { bapp_get, bapp_put } from "$/pg/queries/banking";
import { is_npo_member } from "$/pg/queries/doc-holders";
import type { DbOrTx } from "$/pg/queries/helpers";
import { npo_owned_by_regnum } from "$/pg/queries/npo";
import { npo_admin_member, npo_admins, user_npos } from "$/pg/queries/user";
import { user as user_table } from "$/pg/schema/auth";
import { banking_apps } from "$/pg/schema/banking";
import { hosted_sites, site_sessions } from "$/pg/schema/hosted-sites";
import { npos } from "$/pg/schema/npo";
import { partner_members } from "$/pg/schema/partner";
import { user_invites, user_npo_memberships } from "$/pg/schema/user";
import { create_test_db } from "$/pg/test-utils/pglite";
import { begin_sign_in, finish_sign_in, site_exists } from "$/site-auth/flow";
import {
  create_site_session,
  read_site_session,
  SITE_SESSION_COOKIE,
  SITE_SESSION_HOURS,
} from "$/site-auth/session";
import { read_state, sign_state } from "$/stripe-connect/state";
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
    await put_members(route_db, npo.id, 1, [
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
    await put_members(route_db, npo.id, 1, [
      { email: "jane@hope.test", money: false },
    ]);

    expect(await mdlwr(jane, npo.id)).toBe(403);
    expect(await user_npos(jane.id)).toEqual([]);
    expect((await npo_admins(npo.id)).map((a) => a.email)).toEqual([]);

    await put_members(route_db, npo.id, 2, [
      { email: "jane@hope.test", money: true },
    ]);
    expect(await mdlwr(jane, npo.id)).toBe(200);
  });

  it("matches the email whatever its case", async () => {
    const npo = await nonprofit(true);
    const jane = await person("Jane@Hope.test");
    await put_members(route_db, npo.id, 1, [
      { email: "jane@hope.test", money: true },
    ]);
    expect(await mdlwr(jane, npo.id)).toBe(200);
  });

  it("refuses the same email when it is not verified", async () => {
    const npo = await nonprofit(true);
    const jane = await person("jane@hope.test", false);
    await put_members(route_db, npo.id, 1, [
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
    await put_members(route_db, npo.id, 1, [
      { email: "jane@hope.test", money: true },
    ]);
    expect(await mdlwr(jane, npo.id)).toBe(200);

    await put_members(route_db, npo.id, 2, [
      { email: "someone@hope.test", money: true },
    ]);

    expect(await mdlwr(jane, npo.id)).toBe(403);
    expect(await user_npos(jane.id)).toEqual([]);
  });

  it("is judged by the email the person has now", async () => {
    const npo = await nonprofit(true);
    const jane = await person("jane@hope.test");
    await put_members(route_db, npo.id, 1, [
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
    await put_members(route_db, npo.id, 1, [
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
    await put_members(route_db, npo.id, 1, []);
    expect(await mdlwr(member, npo.id)).toBe(403);
  });

  it("a listed person who also holds a row is one nonprofit, not two", async () => {
    const npo = await nonprofit(true);
    const jane = await person("jane@hope.test");
    await hold(jane.id, npo.id);
    await put_members(route_db, npo.id, 1, [
      { email: "jane@hope.test", money: true },
    ]);

    expect(await user_npos(jane.id)).toEqual([{ id: npo.id }]);
  });
});

describe("a nonprofit accepted with a site that has not been ready yet", () => {
  const held = async () => {
    const npo = await nonprofit(true);
    await db()
      .update(hosted_sites)
      .set({ from_application: true, opened_at: null })
      .where(eq(hosted_sites.npo_id, npo.id));
    return npo;
  };
  const open = (npo_id: number) =>
    db()
      .update(hosted_sites)
      .set({ opened_at: new Date().toISOString() })
      .where(eq(hosted_sites.npo_id, npo_id));

  it("opens for nobody, by a membership row or by its site's list, until the site is ready", async () => {
    const npo = await held();
    const member = await person("ada@hope.test");
    await hold(member.id, npo.id);
    expect(await mdlwr(member, npo.id)).toBe(403);
    expect(await user_npos(member.id)).toEqual([]);

    await put_members(db() as never, npo.id, 1, [
      { email: "ada@hope.test", money: true },
    ]);
    expect(await mdlwr(member, npo.id)).toBe(403);

    await open(npo.id);
    expect(await mdlwr(member, npo.id)).toBe(200);
  });

  it("refuses a person signed in through the site until then", async () => {
    const npo = await held();
    await put_members(db() as never, npo.id, 1, [
      { email: "ada@hope.test", money: true },
    ]);
    const { token } = await create_site_session(db() as never, {
      npo_id: npo.id,
      email: "ada@hope.test",
    });
    const asks = () =>
      read_site_session(
        db() as never,
        new Request("https://app.test", {
          headers: { cookie: `${SITE_SESSION_COOKIE}=${token}` },
        })
      );
    expect(await asks()).toBeNull();
    await open(npo.id);
    expect(await asks()).not.toBeNull();
  });
});

describe("what the list does not change", () => {
  it("a nonprofit with no site keeps going by membership rows, whatever a partner's list says", async () => {
    const npo = await nonprofit(false);
    const member = await person("member@plain.test");
    const listed = await person("listed@plain.test");
    await hold(member.id, npo.id);
    await put_members(route_db, npo.id, 1, [
      { email: "listed@plain.test", money: true },
    ]);

    expect(await mdlwr(member, npo.id)).toBe(200);
    expect(await mdlwr(listed, npo.id)).toBe(403);
  });

  it("platform staff get in anywhere", async () => {
    const npo = await nonprofit(true);
    const staff = await person("staff@bg.test", true, "admin");
    await put_members(route_db, npo.id, 1, [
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
    await put_members(route_db, hosted.id, 1, [
      { email: "jane@hope.test", money: true },
    ]);
    await put_members(route_db, hosted_removed.id, 1, [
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
    await put_members(route_db, npo.id, 1, [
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

  it.each([
    ["added", "Bank account added", handle_banking_new_account],
    ["default", "Default bank account changed", handle_banking_set_default],
    ["removed", "Bank account removed", handle_banking_deleted],
  ] as const)(
    "emails the money team when a bank account is %s",
    async (change, subject_part, send) => {
      const npo = await nonprofit(true);
      const former = await person("former@hope.test");
      await hold(former.id, npo.id);
      await put_members(db(), npo.id, 1, [
        { email: "money@hope.test", money: true },
        { email: "other@hope.test", money: false },
      ]);
      const mail = vi.mocked(send_email_or_throw);
      mail.mockClear();

      await send({
        npo_id: npo.id,
        bank_id: "10001",
        bank_summary: "USD account ending in 1234",
        changed_at: "2026-12-09T18:42:00.000Z",
      });

      expect(mail).toHaveBeenCalledOnce();
      const { node, subject, to } = mail.mock.calls[0]![0];
      expect(to).toEqual(["money@hope.test"]);
      expect(subject).toContain(subject_part);
      const text = await render(node as never, { plainText: true });
      expect(text).toContain("USD account ending in 1234");
      expect(text).toContain(change);
      expect(text).toContain("10:42 AM Pacific Time");
    }
  );

  it("sends no bank change notice when nobody has money access", async () => {
    const npo = await nonprofit(true);
    await put_members(db(), npo.id, 1, [
      { email: "other@hope.test", money: false },
    ]);
    const mail = vi.mocked(send_email_or_throw);
    mail.mockClear();

    await handle_banking_new_account({
      npo_id: npo.id,
      bank_id: "10001",
      bank_summary: "USD account ending in 1234",
      changed_at: "2026-12-09T18:42:00.000Z",
    });

    expect(mail).not.toHaveBeenCalled();
  });

  it("falls back cleanly when bank_summary and changed_at are omitted", async () => {
    const npo = await nonprofit(true);
    await put_members(db(), npo.id, 1, [
      { email: "money@hope.test", money: true },
    ]);
    const mail = vi.mocked(send_email_or_throw);
    mail.mockClear();

    await handle_banking_deleted({ npo_id: npo.id });

    expect(mail).toHaveBeenCalledOnce();
    const { node } = mail.mock.calls[0]![0];
    const text = await render(node as never, { plainText: true });
    expect(text).toContain("A bank account was removed");
    expect(text).not.toContain("Pacific Time");
  });

  it("are the membership rows while no list is stored", async () => {
    const npo = await nonprofit(true);
    const member = await person("member@hope.test");
    await hold(member.id, npo.id);
    expect((await npo_admins(npo.id)).map((a) => a.email)).toEqual([
      "member@hope.test",
    ]);
  });

  /** a pending invite to `npo`, from someone who is already a user */
  const invite = async (email: string, npo: { id: number; name: string }) => {
    const inviter = await person(`inviter-${++n}@hope.test`);
    await db()
      .insert(user_invites)
      .values({
        invitee: email,
        invitee_first: "Pat",
        invitor_id: inviter.id,
        npo_name: npo.name,
        npo_id: npo.id,
        expire_at: new Date(Date.now() + 86_400_000).toISOString(),
      });
  };

  it("a hosted nonprofit's list decides, invites included: a pending invite the list omits or sets to no money gets no mail, one with money does", async () => {
    const npo = await nonprofit(true);
    await put_members(route_db, npo.id, 1, [
      { email: "money@hope.test", money: true },
      { email: "nomoney@hope.test", money: false },
    ]);
    await invite("money@hope.test", npo);
    await invite("nomoney@hope.test", npo);
    await invite("omitted@hope.test", npo);

    const admins = await npo_admins(npo.id);

    expect(admins.map((a) => a.email).sort()).toEqual(["money@hope.test"]);
    expect(admins.some((a) => a.pending)).toBe(false);
  });

  it("a nonprofit with no site keeps its pending invites, and so does a hosted one before any list arrives", async () => {
    const plain = await nonprofit(false);
    const hosted = await nonprofit(true);
    await invite("pending-a@x.test", plain);
    await invite("pending-b@x.test", hosted);

    expect(
      (await npo_admins(plain.id)).map((a) => [a.email, a.pending])
    ).toEqual([["pending-a@x.test", true]]);
    expect(
      (await npo_admins(hosted.id)).map((a) => [a.email, a.pending])
    ).toEqual([["pending-b@x.test", true]]);
  });
});

describe("the other places that ask whether a person may act for a nonprofit", () => {
  it("is_npo_member follows the list", async () => {
    const hosted = await nonprofit(true);
    const plain = await nonprofit(false);
    const jane = await person("jane@hope.test");
    await hold(jane.id, plain.id);
    await put_members(route_db, hosted.id, 1, [
      { email: "jane@hope.test", money: true },
    ]);

    expect(await is_npo_member(jane.id, [hosted.id])).toBe(true);
    expect(await is_npo_member(jane.id, [plain.id])).toBe(true);
    await put_members(route_db, hosted.id, 2, []);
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
    await put_members(route_db, npo.id, 1, [
      { email: "jane@hope.test", money: true },
    ]);
    expect((await owned(npo))?.id).toBe(npo.id);
  });

  it("a list with nobody holding money access owns nothing; one with somebody does", async () => {
    const npo = await nonprofit(true);
    await put_members(route_db, npo.id, 1, [
      { email: "a@hope.test", money: false },
    ]);
    expect(await owned(npo)).toBeUndefined();
    await put_members(route_db, npo.id, 2, [
      { email: "a@hope.test", money: false },
      { email: "b@hope.test", money: true },
    ]);
    expect((await owned(npo))?.id).toBe(npo.id);
  });

  it("an empty list, or a list for a nonprofit with no site, owns nothing", async () => {
    const hosted = await nonprofit(true);
    const plain = await nonprofit(false);
    await put_members(route_db, hosted.id, 1, []);
    await put_members(route_db, plain.id, 1, [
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
      expect(res).toEqual({
        to: "/marketplace",
        site_domain: "better.giving",
        hosting: false,
      });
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
    await put_members(route_db, npo.id, 1, [
      { email: "jane@hope.test", money: true },
    ]);

    expect(await landing(jane)).toBe(`/admin/${npo.id}/dashboard`);
  });

  it("a person the list dropped goes to the marketplace, whatever row they hold", async () => {
    const npo = await nonprofit(true);
    const jane = await person("jane@hope.test");
    await hold(jane.id, npo.id);
    await put_members(route_db, npo.id, 1, [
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
    await put_members(route_db, npo.id, 1, [{ email, money }]);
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

  /** who the proxy takes the caller for: the one user a recipient it creates
   * is granted to */
  const granted_to = async (cookie: string, referer?: string) => {
    const res = await wise("v1/accounts", {
      cookie,
      referer,
      method: "POST",
      body: "{}",
    });
    expect(res.status).toBe(200);
    const { bg_grant } = await res.json();
    const ids = [
      ...(await db().select({ id: site_sessions.id }).from(site_sessions)).map(
        site_user_id
      ),
      current.user.id,
    ];
    for (const id of ids) {
      if (await verify_recipient(id, 4242, bg_grant)) return id;
    }
    return null;
  };

  describe("the Wise proxy behind the bank form", () => {
    it("refuses a caller with no session at all, as it always did", async () => {
      expect((await wise("v1/currencies")).status).toBe(401);
      expect(wise_calls()).toHaveLength(0);
    });

    it("answers a site session", async () => {
      const m = await member();
      const res = await wise("v1/currencies", { cookie: m.cookie });

      expect(res.status).toBe(200);
      expect(wise_calls()).toHaveLength(1);
      expect(String(wise_calls()[0][0])).toMatch(/\/v1\/currencies$/);
    });

    it("keeps its own list of what it forwards for a site session too", async () => {
      const m = await member();
      const res = await wise("v1/profiles", { cookie: m.cookie });
      expect(res.status).toBe(403);
      expect(wise_calls()).toHaveLength(0);
    });

    it("hands a created recipient a grant that is the site session's own", async () => {
      const m = await member();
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

    it("refuses a member whose Money access is off", async () => {
      const m = await member();
      await put_members(route_db, m.npo.id, 2, [
        { email: "ada@hope.test", money: false },
      ]);

      const res = await wise("v1/currencies", { cookie: m.cookie });

      expect(res.status).toBe(401);
      expect(wise_calls()).toHaveLength(0);
    });

    it("refuses a site session once its site is no longer live", async () => {
      const m = await member();
      await db()
        .update(hosted_sites)
        .set({ state: "paused" })
        .where(eq(hosted_sites.npo_id, m.npo.id));

      expect((await wise("v1/currencies", { cookie: m.cookie })).status).toBe(
        401
      );
    });

    it("goes by the site session when an account that does not reach the nonprofit is signed in beside it", async () => {
      const m = await member();
      current.user = { id: "u-donor", email: "donor@x.test", role: "user" };

      // the layout reads this person as the site session, so the form does too
      expect(await granted_to(m.cookie)).toBe(site_user_id({ id: m.id }));
    });

    it("goes by the account when it reaches the nonprofit, whatever site cookie it carries", async () => {
      const m = await member();
      // a hosted nonprofit is reached by its stored list, so the account is on it
      const admin = await person("boss@hope.test");
      await put_members(route_db, m.npo.id, 2, [
        { email: "ada@hope.test", money: true },
        { email: "boss@hope.test", money: true },
      ]);
      current.user = admin;

      expect(await granted_to(m.cookie)).toBe(admin.id);
    });

    it("goes by the account on a page of a nonprofit it reaches, though the site cookie is for another", async () => {
      const m = await member();
      const other = await nonprofit(true);
      const boss = await person("boss@other.test");
      await put_members(route_db, other.id, 1, [
        { email: "boss@other.test", money: true },
      ]);
      current.user = boss;
      const page = `https://app.test/admin/${other.id}/banking/new`;

      // the page is the other nonprofit's, and the account reaches it
      expect(await granted_to(m.cookie, page)).toBe(boss.id);
      // from the site's own page the site session is who is acting
      expect(
        await granted_to(
          m.cookie,
          `https://app.test/admin/${m.npo.id}/banking/new`
        )
      ).toBe(site_user_id({ id: m.id }));
    });

    it("goes by the account for staff, whatever site cookie it carries", async () => {
      const m = await member();
      current.user = { id: "u-staff", email: "s@x.test", role: "admin" };
      expect(await granted_to(m.cookie)).toBe("u-staff");
    });

    it("goes by the account on a page that is not an admin page, such as the referral payout", async () => {
      const m = await member();
      const donor = { id: "u-donor", email: "donor@x.test", role: "user" };
      current.user = donor;

      // the site has no part in that page
      expect(
        await granted_to(
          m.cookie,
          "https://app.test/dashboard/referrals/payout"
        )
      ).toBe(donor.id);
    });

    it("ignores a referer from another site", async () => {
      const m = await member();
      const other = await nonprofit(true);
      const boss = await person("boss@other.test");
      await put_members(route_db, other.id, 1, [
        { email: "boss@other.test", money: true },
      ]);
      current.user = boss;
      // no page to go by: the site session's own nonprofit stands in
      expect(
        await granted_to(
          m.cookie,
          `https://elsewhere.test/admin/${other.id}/banking/new`
        )
      ).toBe(site_user_id({ id: m.id }));
    });

    it("leaves an account session as it was: no site lookup", async () => {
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
        url: "r2://private/docs/x/statement.pdf",
      });
    });

    it("refuses a caller with no session", async () => {
      expect(status_of(await upload(undefined))).toBe(401);
      expect(blob_put).not.toHaveBeenCalled();
    });

    it("files a site session's document in its own folder, so its bank post can name it", async () => {
      const m = await member();
      expect(status_of(await upload(m.cookie))).toBe(200);

      const [path] = blob_put.mock.calls[0];
      expect(path.startsWith(`docs/${site_user_id({ id: m.id })}/`)).toBe(true);
    });

    it("files under the site session when an account that does not reach the nonprofit is signed in beside it", async () => {
      const m = await member();
      current.user = { id: "u-donor", email: "donor@x.test", role: "user" };

      expect(status_of(await upload(m.cookie))).toBe(200);

      const [path] = blob_put.mock.calls[0];
      expect(path.startsWith(`docs/${site_user_id({ id: m.id })}/`)).toBe(true);
    });

    it("gives a site session no way into the public image store", async () => {
      const m = await member();
      expect(status_of(await upload(m.cookie, "image"))).toBe(403);
      expect(blob_put).not.toHaveBeenCalled();
    });

    it("refuses a member whose Money access is off", async () => {
      const m = await member();
      await put_members(route_db, m.npo.id, 2, [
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
      await put_members(route_db, m.npo.id, 2, [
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

describe("the site sign-in routes", () => {
  beforeEach(async () => {
    vi.unstubAllGlobals();
    const npo = await seed_npo(db(), {
      slug: "lantern",
      registration_number: "EIN-R",
    });
    await db()
      .insert(hosted_sites)
      .values({
        npo_id: npo.id,
        label: "lantern-street",
        state: "live",
        ...stored_client({ client_id: "bgp_x", client_secret: "bgcs_y" }),
      });
    await put_members(route_db, npo.id, 1, [
      { email: "a@l.test", money: true },
    ]);
  });

  const site_call = (fn: any, url: string, init?: RequestInit) =>
    fn({
      ...doc_args(new Request(url, init)),
      params: { label: "lantern-street" },
    });

  it("the site-address step sends a live site's address on and says so for none", async () => {
    const body = (site: string) => {
      const f = new FormData();
      f.set("site", site);
      return site_call(slug_action, "https://app.test/login/site", {
        method: "POST",
        body: f,
      });
    };
    for (const typed of [
      "lantern-street",
      " Lantern-Street.better.giving ",
      "https://lantern-street.better.giving/",
    ]) {
      const res = (await body(typed)) as Response;
      expect(res.headers.get("location")).toBe("/auth/site/lantern-street");
    }
    for (const typed of [
      "lantern-stret",
      "",
      "a b",
      "../x",
      "lantern-street.evil.example",
    ]) {
      const res: any = await body(typed);
      expect(res.error).toBe(
        "No hosted site has that address. Check it and try again."
      );
      expect(res.site).toBe(typed);
    }
  });

  it("the way in sends the person to the site, and an unknown address back to sign in", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({
        issuer: "https://lantern-street.better.giving",
        authorization_endpoint:
          "https://lantern-street.better.giving/authorize",
        token_endpoint: "https://lantern-street.better.giving/token",
        jwks_uri: "https://lantern-street.better.giving/jwks",
      })
    );
    const res = (await site_call(
      site_start,
      "https://app.test/auth/site/lantern-street?next=/admin/1/dashboard"
    )) as Response;
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toMatch(
      /^https:\/\/lantern-street\.better\.giving\/authorize\?/
    );
    expect(res.headers.get("set-cookie")).toContain("bg_site_flow=");

    const none = (await site_start({
      ...doc_args(new Request("https://app.test/auth/site/nope-site")),
      params: { label: "nope-site" },
    } as never)) as Response;
    expect(none.headers.get("location")).toBe(
      "https://app.test/login?site_error=no_site"
    );
  });

  describe("a test site at its own origin", () => {
    const LABEL = "lantern-street";
    const OVER = "https://demo.example.test";
    const DISCOVERY = "/.well-known/openid-configuration";

    afterEach(() => {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    });

    const start = async () => {
      const asked: string[] = [];
      vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
        const url = String(input);
        asked.push(url);
        if (url !== `${OVER}${DISCOVERY}`) {
          return new Response("", { status: 404 });
        }
        return Response.json({
          issuer: OVER,
          authorization_endpoint: `${OVER}/oauth2/authorize`,
          token_endpoint: `${OVER}/oauth2/token`,
          jwks_uri: `${OVER}/oauth2/jwks`,
          code_challenge_methods_supported: ["S256"],
        });
      });
      const res: Response = await site_call(
        site_start,
        `https://app.test/auth/site/${LABEL}`
      );
      expect(res.status).toBe(302);
      return { asked, target: new URL(res.headers.get("location")!) };
    };

    test("the declared origin controls discovery and sign-in", async () => {
      vi.stubEnv(
        "HOSTED_SITE_ORIGIN_OVERRIDES",
        `other=https://x.test,${LABEL}=${OVER}`
      );
      const { asked, target } = await start();
      expect(asked).toEqual([`${OVER}${DISCOVERY}`]);
      expect(target.origin).toBe(OVER);
      expect(target.pathname).toBe("/oauth2/authorize");
      expect(target.searchParams.get("redirect_uri")).toBe(
        `${base_url}/auth/site/callback`
      );
    });

    test.each([
      undefined,
      "garbage",
      `${LABEL}=not a url`,
      `${LABEL}=http://plain.test`,
      `=${OVER}`,
    ])("override %s falls back to the site host", async (value) => {
      vi.stubEnv("HOSTED_SITE_ORIGIN_OVERRIDES", value);
      const { asked, target } = await start();
      expect(asked).toEqual([`https://${LABEL}.better.giving${DISCOVERY}`]);
      expect(target.pathname).toBe("/login");
      expect(target.searchParams.get("site_error")).toBe("failed");
    });
  });

  it("a callback with no flow goes back to sign in with what to say, and clears the flow cookie", async () => {
    const res = (await site_call(
      site_callback,
      "https://app.test/auth/site/callback?code=c&state=s"
    )) as Response;
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(
      "https://app.test/login?site_error=failed"
    );
    expect(res.headers.get("set-cookie")).toContain("bg_site_flow=;");
  });
});

describe("filing a bank account as a site session", () => {
  const sid = createHash("sha256").update("tok").digest("hex");
  const site = { id: sid, npo_id: 0, email: "marisol@lanternstreet.org" };

  beforeEach(async () => {
    await db().delete(banking_apps);
    await db().delete(site_sessions);
    await db().delete(hosted_sites);
    await db().delete(npos);
    const npo = await seed_npo(db(), {
      slug: "l",
      registration_number: "EIN-Z",
    });
    site.npo_id = npo.id;
    await db()
      .insert(site_sessions)
      .values({
        id: sid,
        npo_id: npo.id,
        email: site.email,
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      });
  });

  /** the private R2 reference prefix */
  const STORE = "r2://private";
  const mine = () => `${STORE}/docs/${site_user_id(site)}/statement-abc.pdf`;

  /** the post that files a new account, as the layout leaves the request */
  const file = (recipient: string, statement = mine()) => {
    const context = new RouterContextProvider();
    context.set(site_ctx, site as never);
    context.set(admin_ctx, site.npo_id);
    context.set(mock_user_ctx, { id: site_user_id(site) } as never);
    return (bank_post as any)({
      request: new Request(
        `https://app.test/admin/${site.npo_id}/banking/new`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            wiseRecipientID: recipient,
            endowmentID: site.npo_id,
            bankSummary: "USD account ending in 1234",
            bankStatementFile: { name: "s.pdf", publicUrl: statement },
          }),
        }
      ),
      params: { id: String(site.npo_id) },
      context,
    }) as Promise<Response>;
  };
  const status_of = (r: Response | any) => r.init?.status ?? r.status;
  const row = (id: string) => ({
    id,
    bank_summary: "USD account ending in 1234",
    bank_statement_url: "https://x/y.pdf",
    rejection_reason: "",
    status: "under-review" as const,
    date_created: new Date().toISOString(),
  });

  it("refuses a statement that is not the member's own", async () => {
    const res = await file("40000001", `${STORE}/docs/someone-else/s.pdf`);
    expect(status_of(res)).toBe(400);
  });

  it("refuses a recipient already on file for another nonprofit", async () => {
    const other = await seed_npo(db(), {
      slug: "o",
      registration_number: "EIN-O",
    });
    await bapp_put(db() as never, { ...row("40000001"), npo_id: other.id });

    expect(status_of(await file("40000001"))).toBe(409);
  });

  it("refuses the eleventh account", async () => {
    for (let i = 0; i < 10; i++) {
      await bapp_put(db() as never, {
        ...row(`3000000${i}`),
        npo_id: site.npo_id,
      });
    }
    expect(status_of(await file("40000001"))).toBe(400);
  });

  it("files the account, and another one after it", async () => {
    expect(status_of(await file("40000001"))).toBe(302);
    expect((await bapp_get("40000001"))?.npo_id).toBe(site.npo_id);
    expect(status_of(await file("40000002"))).toBe(302);
    expect((await bapp_get("40000002"))?.npo_id).toBe(site.npo_id);
  });

  it("a retried submit of an account already on file succeeds", async () => {
    await bapp_put(db() as never, {
      ...row("40000001"),
      npo_id: site.npo_id,
    });

    expect(status_of(await file("40000001"))).toBe(302);
  });
});

describe("connecting Stripe and opening a statement from a site session", () => {
  /** a hosted nonprofit with one listed person signed in through it */
  async function listed(money = true) {
    const npo = await nonprofit(true);
    await put_members(route_db, npo.id, 1, [{ email: "ada@hope.test", money }]);
    const { token } = await create_site_session(db() as never, {
      npo_id: npo.id,
      email: "ada@hope.test",
    });
    return {
      npo,
      cookie: `${SITE_SESSION_COOKIE}=${token}`,
      id: createHash("sha256").update(token).digest("hex"),
    };
  }
  const get = (route: any, url: string, cookie?: string) =>
    route({
      ...doc_args(new Request(url, { headers: cookie ? { cookie } : {} })),
      params: {},
      context: {},
    }).catch((e: unknown) => e) as Promise<Response>;
  const location = (res: Response) =>
    new URL(res.headers.get("location") ?? "/", "https://app.test");

  beforeEach(() => {
    current.user = null;
    stripe_token.mockReset();
    stripe_token.mockResolvedValue({ stripe_user_id: "acct_site_1" });
  });

  describe("the start", () => {
    const start = (npo_id: number, cookie?: string) =>
      get(
        stripe_start,
        `https://app.test/api/stripe-connect/start?kind=npo&npo_id=${npo_id}`,
        cookie
      );

    it("sends a site session on to Stripe as its own stand-in user", async () => {
      const m = await listed();
      const res = await start(m.npo.id, m.cookie);
      expect(location(res).origin).toBe("https://connect.stripe.test");
      const read = read_state(location(res).searchParams.get("state"));
      expect(read.status).toBe("valid");
      if (read.status === "invalid") return;
      expect(read.state.uid).toBe(site_user_id({ id: m.id }));
      expect(read.state.t).toEqual({ kind: "npo", npo_id: m.npo.id });
    });

    it("refuses another nonprofit, a member with no money access, and no session", async () => {
      const m = await listed();
      const other = await nonprofit(true);
      expect((await start(other.id, m.cookie)).status).toBe(403);

      const no_money = await listed(false);
      expect(
        location(await start(no_money.npo.id, no_money.cookie)).origin
      ).not.toBe("https://connect.stripe.test");
      expect(location(await start(m.npo.id)).origin).not.toBe(
        "https://connect.stripe.test"
      );
    });

    it("leaves an account as it was: staff go straight on", async () => {
      const npo = await nonprofit(true);
      current.user = { id: "u-staff", email: "s@x.test", role: "admin" };
      expect(location(await start(npo.id)).origin).toBe(
        "https://connect.stripe.test"
      );
    });
  });

  describe("the callback", () => {
    const state_for = (npo_id: number, uid: string) =>
      sign_state({ t: { kind: "npo", npo_id }, uid, replace: false });
    const call_back = (state: string, cookie?: string) =>
      get(
        stripe_callback,
        `https://app.test/api/stripe-connect/callback?code=c&state=${encodeURIComponent(state)}`,
        cookie
      );
    const held = async (npo_id: number) =>
      (await db().select().from(npos).where(eq(npos.id, npo_id)))[0]
        .stripe_account_id;

    it("connects for a site session", async () => {
      const m = await listed();
      const res = await call_back(
        state_for(m.npo.id, site_user_id({ id: m.id })),
        m.cookie
      );

      expect(location(res).searchParams.get("stripe_connect")).toBe(
        "connected"
      );
      expect(await held(m.npo.id)).toBe("acct_site_1");
    });

    it("connects nothing when the account is already another nonprofit's", async () => {
      const m = await listed();
      await db()
        .update(npos)
        .set({ stripe_account_id: "acct_site_1" })
        .where(eq(npos.id, (await nonprofit(false)).id));

      const res = await call_back(
        state_for(m.npo.id, site_user_id({ id: m.id })),
        m.cookie
      );

      expect(location(res).searchParams.get("stripe_connect_reason")).toBe(
        "already_linked"
      );
      expect(await held(m.npo.id)).toBeNull();
    });

    it("refuses a state someone else started, and another nonprofit's", async () => {
      const m = await listed();
      const other = await nonprofit(true);

      const foreign = await call_back(
        state_for(m.npo.id, "someone-else"),
        m.cookie
      );
      expect(location(foreign).searchParams.get("stripe_connect_reason")).toBe(
        "forbidden"
      );
      const elsewhere = await call_back(
        state_for(other.id, site_user_id({ id: m.id })),
        m.cookie
      );
      expect(
        location(elsewhere).searchParams.get("stripe_connect_reason")
      ).toBe("forbidden");
      expect(await held(other.id)).toBeNull();
    });

    it("leaves an account as it was: staff connect", async () => {
      const npo = await nonprofit(true);
      current.user = { id: "u-staff", email: "s@x.test", role: "admin" };
      const res = await call_back(state_for(npo.id, "u-staff"));
      expect(location(res).searchParams.get("stripe_connect")).toBe(
        "connected"
      );
      expect(await held(npo.id)).toBe("acct_site_1");
    });
  });

  describe("opening a saved statement", () => {
    const STORE = "r2://private";
    const statement = (tag: string) => `${STORE}/docs/x/${tag}.pdf`;
    const file = async (npo_id: number, url: string) =>
      bapp_put(db() as never, {
        id: String(40_000_000 + npo_id),
        npo_id,
        bank_summary: "USD account ending in 1234",
        bank_statement_url: url,
        rejection_reason: "",
        status: "under-review",
        date_created: new Date().toISOString(),
      });
    const open = (url: string, cookie?: string) =>
      get(
        docs_loader,
        `https://app.test/api/docs?ref=${encodeURIComponent(url)}`,
        cookie
      );

    beforeEach(() => {
      blob_get.mockReset();
      blob_get.mockImplementation(async () => ({
        statusCode: 200,
        stream: new Response("%PDF-1.7").body,
        blob: { contentType: "application/pdf" },
      }));
    });

    it("lets a site session open its own nonprofit's statement, and not another's or one nobody holds", async () => {
      const m = await listed();
      const other = await nonprofit(true);
      await file(m.npo.id, statement("mine"));
      await file(other.id, statement("theirs"));

      const mine = await open(statement("mine"), m.cookie);
      expect(mine.status).toBe(200);
      expect(mine.headers.get("content-type")).toBe("application/pdf");
      expect((await open(statement("theirs"), m.cookie)).status).toBe(404);
      expect((await open(statement("nobody"), m.cookie)).status).toBe(404);
    });

    it("sends no session, and a member whose money access is off, to sign in", async () => {
      const m = await listed(false);
      await file(m.npo.id, statement("mine"));
      expect((await open(statement("mine"))).status).toBe(302);
      expect((await open(statement("mine"), m.cookie)).status).toBe(302);
    });

    it("judges an account as it always was: not a member, not found", async () => {
      const npo = await nonprofit(true);
      await file(npo.id, statement("held"));
      current.user = { id: "u-donor", email: "d@x.test", role: "user" };
      expect((await open(statement("held"))).status).toBe(404);
    });
  });
});

describe("a site sign-in, start to session", () => {
  const as_db = (x: unknown) => x as DbOrTx;
  const BASE = "https://app.test";
  const LABEL = "lantern-street";
  const ORIGIN = `https://${LABEL}.better.giving`;
  const CLIENT = { client_id: "bgp_test-client", client_secret: "bgcs_secret" };

  let t: TestDb;
  let npo_id: number;

  beforeAll(async () => {
    t = await create_test_db();
  }, 30_000);
  afterAll(async () => {
    await t?.client.close();
  });

  beforeEach(async () => {
    await t.db.delete(site_sessions);
    await t.db.delete(partner_members);
    await t.db.delete(hosted_sites);
    await t.db.delete(npos);
    const npo = await seed_npo(t.db, {
      slug: "lantern",
      registration_number: "EIN-L",
    });
    npo_id = npo.id;
    await t.db.insert(hosted_sites).values({
      npo_id,
      label: LABEL,
      state: "live",
      ...stored_client(CLIENT),
    });
    await put_members(as_db(t.db), npo_id, 1, [
      { email: "ada@lantern.test", money: true },
      { email: "bo@lantern.test", money: false },
    ]);
  });

  /** a stand-in for the site's sign-in: discovery, token endpoint and JWKS, with
   * what it signs in the test's hands */
  interface IProvider {
    claims: Record<string, unknown>;
    /** sign with another key than the published one */
    rogue_key?: boolean;
    discovery?: Record<string, unknown>;
    seen: {
      authorize?: URL;
      token_body?: URLSearchParams;
      token_auth?: string;
    };
    fetch: typeof fetch;
  }

  async function provider(over: Partial<IProvider> = {}): Promise<IProvider> {
    const { publicKey, privateKey } = await jose.generateKeyPair("ES256");
    const other = await jose.generateKeyPair("ES256");
    const jwk = {
      ...(await jose.exportJWK(publicKey)),
      kid: "k1",
      alg: "ES256",
    };
    const p: IProvider = {
      claims: {},
      seen: {},
      fetch: async () => new Response("", { status: 500 }),
      ...over,
    };
    p.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === `${ORIGIN}/.well-known/openid-configuration`) {
        return Response.json({
          issuer: ORIGIN,
          authorization_endpoint: `${ORIGIN}/oauth/authorize`,
          token_endpoint: `${ORIGIN}/oauth/token`,
          jwks_uri: `${ORIGIN}/oauth/jwks`,
          code_challenge_methods_supported: ["S256"],
          ...p.discovery,
        });
      }
      if (url === `${ORIGIN}/oauth/jwks`) return Response.json({ keys: [jwk] });
      if (url === `${ORIGIN}/oauth/token`) {
        const body = new URLSearchParams(String(init?.body));
        p.seen.token_body = body;
        p.seen.token_auth =
          new Headers(init?.headers).get("authorization") ?? "";
        const challenge = p.seen.authorize?.searchParams.get("code_challenge");
        const verifier = body.get("code_verifier") ?? "";
        const ok =
          createHash("sha256").update(verifier).digest("base64url") ===
          challenge;
        if (!ok || body.get("code") !== "the-code") {
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        }
        const jwt = await new jose.SignJWT({
          email: "ada@lantern.test",
          email_verified: true,
          name: "Ada",
          nonce: p.seen.authorize?.searchParams.get("nonce"),
          ...p.claims,
        })
          .setProtectedHeader({ alg: "ES256", kid: "k1" })
          .setIssuer(ORIGIN)
          .setAudience(CLIENT.client_id)
          .setSubject("u-1")
          .setIssuedAt()
          .setExpirationTime("10m")
          .sign(p.rogue_key ? other.privateKey : privateKey);
        return Response.json({
          id_token: jwt,
          access_token: "x",
          token_type: "Bearer",
        });
      }
      return new Response("", { status: 404 });
    }) as typeof fetch;
    return p;
  }

  const deps = (p: IProvider, now?: Date) => ({
    db: as_db(t.db),
    base_url: BASE,
    fetch: p.fetch,
    now,
  });

  /** goes to the site and comes back: the callback request the browser makes */
  async function go(
    p: IProvider,
    opts: {
      next?: string | null;
      tweak?: (cb: URL) => void;
      now?: Date;
      cookie?: string | null;
    } = {}
  ) {
    const begun = await begin_sign_in(deps(p, opts.now), {
      label: LABEL,
      next: opts.next ?? null,
      url: new URL(`${BASE}/auth/site/${LABEL}`),
    });
    if (begun.kind !== "redirect") throw new Error(`begin: ${begun.kind}`);
    p.seen.authorize = new URL(begun.to);
    const cb = new URL(`${BASE}/auth/site/callback`);
    cb.searchParams.set("code", "the-code");
    cb.searchParams.set("state", p.seen.authorize.searchParams.get("state")!);
    opts.tweak?.(cb);
    const cookie =
      opts.cookie === undefined ? begun.cookie.split(";")[0] : opts.cookie;
    const done = await finish_sign_in(
      deps(p, opts.now),
      new Request(cb, { headers: cookie ? { cookie } : {} })
    );
    return { begun, done, authorize: p.seen.authorize };
  }

  describe("the way out to the site", () => {
    test("asks the site's sign-in with PKCE S256, state, a nonce, the three scopes and the exact redirect uri", async () => {
      const p = await provider();
      const { authorize } = await go(p);
      const q = authorize.searchParams;
      expect(`${authorize.origin}${authorize.pathname}`).toBe(
        `${ORIGIN}/oauth/authorize`
      );
      expect(q.get("response_type")).toBe("code");
      expect(q.get("client_id")).toBe(CLIENT.client_id);
      expect(q.get("redirect_uri")).toBe(`${BASE}/auth/site/callback`);
      expect(q.get("scope")).toBe("openid email profile");
      expect(q.get("code_challenge_method")).toBe("S256");
      expect(q.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(q.get("state")).toBeTruthy();
      expect(q.get("nonce")).toBeTruthy();
    });

    test("a flow cookie is HttpOnly, scoped to the auth path, and holds nothing readable", async () => {
      const p = await provider();
      const { begun } = await go(p);
      expect(begun.cookie).toContain("HttpOnly");
      expect(begun.cookie).toContain("Path=/auth/site");
      expect(begun.cookie).toContain("Secure");
      expect(begun.cookie).not.toContain(
        p.seen.authorize!.searchParams.get("state")!
      );
    });

    test("no site at that address, a site not live, and an unreachable one", async () => {
      const p = await provider();
      expect(
        (
          await begin_sign_in(deps(p), {
            label: "nope-site",
            next: null,
            url: new URL(BASE),
          })
        ).kind
      ).toBe("no_site");
      await t.db
        .update(hosted_sites)
        .set({ state: "paused" })
        .where(eq(hosted_sites.npo_id, npo_id));
      expect(await site_exists(as_db(t.db), LABEL)).toBeNull();
      await t.db
        .update(hosted_sites)
        .set({ state: "live" })
        .where(eq(hosted_sites.npo_id, npo_id));
      expect(await site_exists(as_db(t.db), ` ${LABEL.toUpperCase()} `)).toBe(
        LABEL
      );

      const down = await provider();
      down.fetch = (async () => {
        throw new Error("down");
      }) as typeof fetch;
      expect(
        (
          await begin_sign_in(deps(down), {
            label: LABEL,
            next: null,
            url: new URL(BASE),
          })
        ).kind
      ).toBe("failed");
    });

    test("a client secret that cannot be opened is no client: no site to sign in to", async () => {
      await t.db
        .update(hosted_sites)
        .set({ platform_client_secret_sealed: "not-a-sealed-secret" })
        .where(eq(hosted_sites.npo_id, npo_id));
      const p = await provider();
      expect(await site_exists(as_db(t.db), LABEL)).toBeNull();
      expect(
        (
          await begin_sign_in(deps(p), {
            label: LABEL,
            next: null,
            url: new URL(BASE),
          })
        ).kind
      ).toBe("no_site");
    });

    test("a site that does not do S256, claims another issuer, or points its endpoints elsewhere is refused", async () => {
      for (const discovery of [
        { code_challenge_methods_supported: ["plain"] },
        { issuer: "https://evil.example" },
        { token_endpoint: "https://evil.example/token" },
        { jwks_uri: `${ORIGIN}.evil.example/jwks` },
      ]) {
        const p = await provider({ discovery });
        expect(
          (
            await begin_sign_in(deps(p), {
              label: LABEL,
              next: null,
              url: new URL(BASE),
            })
          ).kind
        ).toBe("failed");
      }
    });
  });

  describe("the way back", () => {
    test("a good login on the list with money access gets a session and lands on the nonprofit's landing", async () => {
      const p = await provider();
      const { done } = await go(p);
      expect(done.kind).toBe("signed_in");
      if (done.kind !== "signed_in") return;
      expect(done.to).toBe(landing_of(npo_id));
      const session = done.cookies.find((c) =>
        c.startsWith(`${SITE_SESSION_COOKIE}=`)
      )!;
      expect(session).toContain("HttpOnly");
      expect(session).toContain("Secure");
      // the code is traded with PKCE, the exact redirect uri and the client secret
      expect(p.seen.token_body?.get("redirect_uri")).toBe(
        `${BASE}/auth/site/callback`
      );
      expect(p.seen.token_body?.get("code_verifier")).toBeTruthy();
      expect(p.seen.token_auth).toBe(
        `Basic ${Buffer.from(`${CLIENT.client_id}:${CLIENT.client_secret}`).toString("base64")}`
      );
      const read = await read_site_session(
        as_db(t.db),
        new Request(BASE, { headers: { cookie: session.split(";")[0] } })
      );
      expect(read).toMatchObject({ npo_id, email: "ada@lantern.test" });
    });

    test("`next` inside the allowed pages is kept", async () => {
      const p = await provider();
      const { done } = await go(p, {
        next: `/admin/${npo_id}/dashboard/payouts`,
      });
      expect(done.kind === "signed_in" && done.to).toBe(
        `/admin/${npo_id}/dashboard/payouts`
      );
    });

    test("a wrong state is refused", async () => {
      const p = await provider();
      const { done } = await go(p, {
        tweak: (cb) => cb.searchParams.set("state", "forged"),
      });
      expect(done.kind).toBe("failed");
    });

    test("no flow cookie, or an expired one, or a code with no state, is refused", async () => {
      const p = await provider();
      expect((await go(p, { cookie: null })).done.kind).toBe("failed");
      expect((await go(p, { cookie: `bg_site_flow=garbage` })).done.kind).toBe(
        "failed"
      );
      const late = new Date(Date.now() + 605_000);
      const begun = await begin_sign_in(deps(p), {
        label: LABEL,
        next: null,
        url: new URL(BASE),
      });
      if (begun.kind !== "redirect") throw new Error("begin");
      p.seen.authorize = new URL(begun.to);
      const cb = new URL(`${BASE}/auth/site/callback?code=the-code`);
      cb.searchParams.set("state", p.seen.authorize.searchParams.get("state")!);
      const request = () =>
        new Request(cb, { headers: { cookie: begun.cookie.split(";")[0] } });
      // control: the same callback inside the ten minutes signs in
      expect((await finish_sign_in(deps(p), request())).kind).toBe("signed_in");
      expect((await finish_sign_in(deps(p, late), request())).kind).toBe(
        "failed"
      );
    });

    test("a token without exp, iat or sub is refused", async () => {
      const { publicKey, privateKey } = await jose.generateKeyPair("ES256");
      const jwk = {
        ...(await jose.exportJWK(publicKey)),
        kid: "k1",
        alg: "ES256",
      };
      for (const omit of ["exp", "iat", "sub"] as const) {
        const p = await provider();
        const base = p.fetch;
        p.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url === `${ORIGIN}/oauth/jwks`)
            return Response.json({ keys: [jwk] });
          if (url === `${ORIGIN}/oauth/token`) {
            const jwt = new jose.SignJWT({
              email: "ada@lantern.test",
              email_verified: true,
              nonce: p.seen.authorize!.searchParams.get("nonce"),
            })
              .setProtectedHeader({ alg: "ES256", kid: "k1" })
              .setIssuer(ORIGIN)
              .setAudience(CLIENT.client_id);
            if (omit !== "sub") jwt.setSubject("u-1");
            if (omit !== "iat") jwt.setIssuedAt();
            if (omit !== "exp") jwt.setExpirationTime("10m");
            return Response.json({ id_token: await jwt.sign(privateKey) });
          }
          return base(input, init);
        }) as typeof fetch;
        expect((await go(p)).done.kind, omit).toBe("failed");
      }
    });

    test("the site answering with an error is refused", async () => {
      const p = await provider();
      const { done } = await go(p, {
        tweak: (cb) => cb.searchParams.set("error", "access_denied"),
      });
      expect(done.kind).toBe("failed");
    });

    test("a verifier that does not match the challenge, so no tokens, is refused", async () => {
      const p = await provider();
      p.seen.authorize = undefined;
      const { done } = await go(p, {
        tweak: (cb) => cb.searchParams.set("code", "wrong-code"),
      });
      expect(done.kind).toBe("failed");
    });

    test.each([
      ["the wrong nonce", { nonce: "other" }],
      ["an unverified email", { email_verified: false }],
      ["no email_verified at all", { email_verified: undefined }],
      ["no email", { email: undefined }],
      ["a string email_verified", { email_verified: "true" }],
    ])("%s is refused", async (_, claims) => {
      const p = await provider({ claims });
      const { done } = await go(p);
      expect(done.kind).toBe("failed");
      expect(await t.db.select().from(site_sessions)).toHaveLength(0);
    });

    test("a token signed by another key is refused", async () => {
      const p = await provider({ rogue_key: true });
      expect((await go(p)).done.kind).toBe("failed");
    });

    test("a token for another audience, another issuer or past its expiry is refused", async () => {
      // the provider signs aud and iss itself; sign here with a bad one
      const { publicKey, privateKey } = await jose.generateKeyPair("ES256");
      const jwk = {
        ...(await jose.exportJWK(publicKey)),
        kid: "k1",
        alg: "ES256",
      };
      const bad = async (build: (j: jose.SignJWT) => jose.SignJWT) => {
        const p = await provider();
        const base = p.fetch;
        p.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url === `${ORIGIN}/oauth/jwks`)
            return Response.json({ keys: [jwk] });
          if (url === `${ORIGIN}/oauth/token`) {
            const nonce = p.seen.authorize!.searchParams.get("nonce")!;
            const jwt = await build(
              new jose.SignJWT({
                email: "ada@lantern.test",
                email_verified: true,
                nonce,
              })
            )
              .setProtectedHeader({ alg: "ES256", kid: "k1" })
              .sign(privateKey);
            return Response.json({ id_token: jwt });
          }
          return base(input, init);
        }) as typeof fetch;
        return (await go(p)).done.kind;
      };
      expect(
        await bad((j) =>
          j
            .setIssuer(ORIGIN)
            .setAudience("someone-else")
            .setIssuedAt()
            .setExpirationTime("10m")
        )
      ).toBe("failed");
      expect(
        await bad((j) =>
          j
            .setIssuer("https://other.better.giving")
            .setAudience(CLIENT.client_id)
            .setIssuedAt()
            .setExpirationTime("10m")
        )
      ).toBe("failed");
      expect(
        await bad((j) =>
          j
            .setIssuer(ORIGIN)
            .setAudience(CLIENT.client_id)
            .setIssuedAt(1)
            .setExpirationTime(60)
        )
      ).toBe("failed");
    });

    test("a person not on the list is sent back as not on the team, with no session", async () => {
      const p = await provider({ claims: { email: "stranger@else.test" } });
      const { done } = await go(p);
      expect(done).toMatchObject({
        kind: "denied",
        reason: "not_on_team",
        label: LABEL,
      });
      expect(await t.db.select().from(site_sessions)).toHaveLength(0);
    });

    test("a person on the list with money access off is sent back as no money access", async () => {
      const p = await provider({ claims: { email: "Bo@Lantern.test" } });
      const { done } = await go(p);
      expect(done).toMatchObject({ kind: "denied", reason: "no_money" });
      expect(await t.db.select().from(site_sessions)).toHaveLength(0);
    });

    test("before the site has sent a list nobody is admitted", async () => {
      await t.db.delete(partner_members);
      const p = await provider();
      expect((await go(p)).done).toMatchObject({
        kind: "denied",
        reason: "not_on_team",
      });
    });
  });

  describe("`next`", () => {
    test.each([
      "https://evil.example/admin/1/dashboard",
      "//evil.example",
      "/\\evil.example",
      "/dashboard",
      "/admin/999999/dashboard",
      "/admin/ID/members",
      "/admin/ID/dashboardx",
      "/admin/ID/dashboard/../members",
      "/admin/ID/campaigns",
      "javascript:alert(1)",
      "/admin/ID\n/dashboard",
      "",
    ])("%s lands on the landing", (raw) => {
      expect(next_of(7, raw.replace("ID", "7"))).toBe(landing_of(7));
    });

    test.each([
      "/admin/7/dashboard",
      "/admin/7/dashboard/payouts",
      "/admin/7/savings",
      "/admin/7/investments/deposit",
      "/admin/7/banking/new",
      "/admin/7/referrals",
    ])("%s is allowed", (raw) => {
      expect(is_site_page(7, raw)).toBe(true);
      expect(next_of(7, raw)).toBe(raw);
    });

    test("a query rides along on an allowed page", () => {
      expect(next_of(7, "/admin/7/dashboard/payouts?page=2")).toBe(
        "/admin/7/dashboard/payouts?page=2"
      );
    });
  });

  describe("the session", () => {
    const cookie_of = (done: Awaited<ReturnType<typeof go>>["done"]) => {
      if (done.kind !== "signed_in") throw new Error(done.kind);
      return done.cookies
        .find((c) => c.startsWith(`${SITE_SESSION_COOKIE}=`))!
        .split(";")[0];
    };
    const read = (cookie: string, now?: Date) =>
      read_site_session(
        as_db(t.db),
        new Request(BASE, { headers: { cookie } }),
        now
      );

    test("lasts twelve hours and no longer", async () => {
      const p = await provider();
      const start = new Date();
      const cookie = cookie_of((await go(p, { now: start })).done);
      const at = (h: number) => new Date(start.getTime() + h * 3_600_000);
      expect(SITE_SESSION_HOURS).toBe(12);
      expect(await read(cookie, at(11.9))).not.toBeNull();
      expect(await read(cookie, at(12.01))).toBeNull();
    });

    test("ends on the next request once the list drops the person, or turns money access off", async () => {
      const p = await provider();
      const cookie = cookie_of((await go(p)).done);
      expect(await read(cookie)).not.toBeNull();

      await put_members(as_db(t.db), npo_id, 2, [
        { email: "ada@lantern.test", money: false },
      ]);
      expect(await read(cookie)).toBeNull();
      expect(await t.db.select().from(site_sessions)).toHaveLength(0);
      // and it stays gone when the access comes back
      await put_members(as_db(t.db), npo_id, 3, [
        { email: "ada@lantern.test", money: true },
      ]);
      expect(await read(cookie)).toBeNull();
    });

    test("ends on the next request once the list drops the person", async () => {
      const p = await provider();
      const cookie = cookie_of((await go(p)).done);
      await put_members(as_db(t.db), npo_id, 2, [
        { email: "someone@else.test", money: true },
      ]);
      expect(await read(cookie)).toBeNull();
      expect(await t.db.select().from(site_sessions)).toHaveLength(0);
    });

    test("a made-up cookie, and the row's own id, are no session", async () => {
      const p = await provider();
      const cookie = cookie_of((await go(p)).done);
      expect(await read(`${SITE_SESSION_COOKIE}=nope`)).toBeNull();
      const [row] = await t.db.select().from(site_sessions);
      expect(await read(`${SITE_SESSION_COOKIE}=${row.id}`)).toBeNull();
      expect(cookie).not.toContain(row.id);
    });

    test("only the hash of the token is stored", async () => {
      const p = await provider();
      const cookie = cookie_of((await go(p)).done);
      const token = cookie.split("=")[1];
      const rows = await t.db.select().from(site_sessions);
      expect(JSON.stringify(rows)).not.toContain(token);
      expect(rows[0].id).toBe(createHash("sha256").update(token).digest("hex"));
    });

    test("a site that is paused, failed or being repaired shuts the door only while it is not live", async () => {
      const p = await provider();
      const cookie = cookie_of((await go(p)).done);
      expect(await read(cookie)).not.toBeNull();
      for (const state of ["paused", "failed", "creating"] as const) {
        await t.db
          .update(hosted_sites)
          .set({ state })
          .where(eq(hosted_sites.npo_id, npo_id));
        expect(await read(cookie), state).toBeNull();
      }
      await t.db
        .update(hosted_sites)
        .set({ state: "live" })
        .where(eq(hosted_sites.npo_id, npo_id));
      expect(await read(cookie)).not.toBeNull();
    });

    test("a person the list drops stays out when the site is live again", async () => {
      const p = await provider();
      const cookie = cookie_of((await go(p)).done);
      await put_members(as_db(t.db), npo_id, 2, [
        { email: "x@else.test", money: true },
      ]);
      expect(await read(cookie)).toBeNull();
      await put_members(as_db(t.db), npo_id, 3, [
        { email: "ada@lantern.test", money: true },
      ]);
      expect(await read(cookie)).toBeNull();
    });

    test("a site that is no longer hosted ends it", async () => {
      const p = await provider();
      const cookie = cookie_of((await go(p)).done);
      await t.db.delete(hosted_sites).where(eq(hosted_sites.npo_id, npo_id));
      expect(await read(cookie)).toBeNull();
    });
  });
});
