import { createHash } from "node:crypto";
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
// the bank page's code mail and its queue
const fail = vi.hoisted(() => ({ mail: false }));
const mails = vi.hoisted(
  () => [] as Array<{ to: string[]; subject: string; node: unknown }>
);
vi.mock("$/email", () => ({
  send_email_or_throw: vi.fn(async (m: never) => {
    if (fail.mail) throw new Error("smtp down");
    mails.push(m);
  }),
  sender: "t <t@t.com>",
}));
vi.mock("$/kit/queue", () => ({
  receiver: {},
  client: {},
  enqueue: vi.fn(async () => {}),
  don_dist: vi.fn(),
  verify_qstash: vi.fn(),
}));
// the sign-in page's loader, for where it lands a person
// the upload route's store; nothing leaves the machine
const blob_put = vi.hoisted(() => vi.fn());
const blob_get = vi.hoisted(() => vi.fn());
vi.mock("$/blob-store", () => ({
  owns_ref: () => false,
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
import { render } from "react-email";
import { RouterContextProvider } from "react-router";
import { admin_ctx, user_ctx as mock_user_ctx, site_ctx } from "#/.server/auth";
import { verify_recipient } from "#/.server/wise-grant";
import { seed_npo, seed_user } from "#/__tests__/fixtures/funds";
import { doc_args } from "#/__tests__/fixtures/route-args";
import { loader as login_loader } from "#/routes/_app.login/route";
import { action as slug_action } from "#/routes/_app.login_.site/route";
import {
  loader as bank_page,
  action as bank_post,
} from "#/routes/admin.$id.banking.new/api";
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
import {
  hosted_sites,
  site_bank_codes,
  site_sessions,
} from "$/pg/schema/hosted-sites";
import { npos } from "$/pg/schema/npo";
import { partner_members } from "$/pg/schema/partner";
import { user_invites, user_npo_memberships } from "$/pg/schema/user";
import { create_test_db } from "$/pg/test-utils/pglite";
import {
  bank_post_of,
  CODE_TTL_MS,
  consume_unlock,
  is_unlocked,
  MAX_WRONG,
  RESEND_MS,
  read_finish,
  release_unlock,
  send_code,
  sign_finish,
  step_of,
  UNLOCK_MS,
  verify_code,
} from "$/site-auth/bank-code";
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
      await put_members(route_db, m.npo.id, 2, [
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
      expect(await consume_unlock(db() as never, m.id)).not.toBeNull();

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
      await put_members(route_db, m.npo.id, 2, [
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
      await put_members(route_db, other.id, 1, [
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
      await put_members(route_db, other.id, 1, [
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

describe("the emailed bank code", () => {
  const as_db = (x: unknown) => x as DbOrTx;
  let t: TestDb;
  let sid: string;
  let sent: string[];
  const T0 = new Date("2026-12-07T12:00:00Z");
  const at = (ms: number) => new Date(T0.getTime() + ms);

  beforeAll(async () => {
    t = await create_test_db();
  }, 30_000);
  afterAll(async () => {
    await t?.client.close();
  });

  beforeEach(async () => {
    await t.db.delete(site_bank_codes);
    await t.db.delete(site_sessions);
    await t.db.delete(hosted_sites);
    await t.db.delete(npos);
    const npo = await seed_npo(t.db, {
      slug: "l",
      registration_number: "EIN-C",
    });
    sid = createHash("sha256").update("tok").digest("hex");
    await t.db.insert(site_sessions).values({
      id: sid,
      npo_id: npo.id,
      email: "ada@l.test",
      expires_at: at(12 * 3_600_000).toISOString(),
    });
    sent = [];
  });

  const send = (now = T0) =>
    send_code(as_db(t.db), {
      session_id: sid,
      now,
      mail: async (code) => {
        sent.push(code);
      },
    });
  const verify = (code: string, now = T0) =>
    verify_code(as_db(t.db), { session_id: sid, code, now });
  const wrong_of = (code: string) => (code === "000000" ? "111111" : "000000");

  describe("sending a code", () => {
    test("emails six digits and stores no code", async () => {
      expect(await send()).toEqual({ sent: true, wait_s: 30 });
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatch(/^\d{6}$/);
      const rows = await t.db.select().from(site_bank_codes);
      expect(JSON.stringify(rows)).not.toContain(sent[0]);
    });

    test("a second code inside thirty seconds is refused with the seconds left; at thirty it goes", async () => {
      await send();
      expect(await send(at(10_000))).toEqual({ sent: false, wait_s: 20 });
      expect(await send(at(RESEND_MS - 1))).toMatchObject({ sent: false });
      expect(sent).toHaveLength(1);
      expect(await send(at(RESEND_MS))).toMatchObject({ sent: true });
      expect(sent).toHaveLength(2);
    });

    test("two sends at once make one code", async () => {
      const [a, b] = await Promise.all([send(), send()]);
      expect([a.sent, b.sent].sort()).toEqual([false, true]);
      expect(sent).toHaveLength(1);
    });
  });

  describe("checking a code", () => {
    test("the right code opens the form", async () => {
      await send();
      expect(await verify(sent[0], at(1000))).toEqual({ state: "ok" });
      expect(await is_unlocked(as_db(t.db), sid, at(2000))).toBe(true);
    });

    test("a wrong code says so and counts down the tries", async () => {
      await send();
      expect(await verify(wrong_of(sent[0]))).toEqual({
        state: "wrong",
        tries_left: 4,
      });
      expect(await verify(wrong_of(sent[0]))).toEqual({
        state: "wrong",
        tries_left: 3,
      });
      expect(await is_unlocked(as_db(t.db), sid)).toBe(false);
    });

    test("the fifth wrong code kills that code: the right one no longer works", async () => {
      await send();
      for (let i = 1; i < MAX_WRONG; i++) await verify(wrong_of(sent[0]));
      expect(await verify(wrong_of(sent[0]))).toEqual({ state: "too_many" });
      expect(await verify(sent[0])).toEqual({ state: "too_many" });
      expect(await is_unlocked(as_db(t.db), sid, at(1000))).toBe(false);
      expect((await step_of(as_db(t.db), sid, at(1000))).state).toBe(
        "too_many"
      );
      // a new code, once the wait is over, starts clean
      await send(at(RESEND_MS));
      expect(await verify(sent[1], at(RESEND_MS + 1000))).toEqual({
        state: "ok",
      });
    });

    test("many wrong codes at once count to five and no further, and the right code loses", async () => {
      await send();
      const wrongs = Array.from({ length: 12 }, () =>
        verify(wrong_of(sent[0]))
      );
      const right = verify(sent[0]);
      await Promise.all([...wrongs, right]);
      const [row] = await t.db.select().from(site_bank_codes);
      expect(row.wrong_tries).toBeLessThanOrEqual(MAX_WRONG);
      // however the race fell, never five wrong tries and an open form together
      if (row.wrong_tries >= MAX_WRONG) expect(row.verified_at).toBeNull();
    });

    test("a code is good for ten minutes and not a second more; an expired one is no use", async () => {
      await send();
      expect(await verify(sent[0], at(CODE_TTL_MS - 1000))).toEqual({
        state: "ok",
      });
      await t.db.delete(site_bank_codes);
      await send();
      expect(await verify(sent[0], at(CODE_TTL_MS))).toEqual({
        state: "expired",
      });
      expect(await is_unlocked(as_db(t.db), sid, at(CODE_TTL_MS))).toBe(false);
    });

    test("once a code has opened the form it answers only to itself", async () => {
      await send();
      await verify(sent[0]);
      expect(await verify(sent[0], at(1000))).toEqual({ state: "ok" });
      expect(await verify(wrong_of(sent[0]), at(1000))).toEqual({
        state: "none",
      });
    });

    test("a code that was used is spent: it is not in hand, and typing it asks for a new one", async () => {
      await send();
      await verify(sent[0]);
      await consume_unlock(as_db(t.db), sid, at(1000));
      expect((await step_of(as_db(t.db), sid, at(2000))).live).toBe(false);
      expect(await verify(sent[0], at(2000))).toEqual({ state: "expired" });
    });

    test("the stored hash is keyed: the same id and code do not hash to a bare sha-256", async () => {
      await send();
      const [row] = await t.db.select().from(site_bank_codes);
      const bare = createHash("sha256")
        .update(`${row.id}:${sent[0]}`)
        .digest("hex");
      expect(row.code_hash).not.toBe(bare);
    });

    test("no code sent yet", async () => {
      expect(await verify("123456")).toEqual({ state: "none" });
    });

    test("only the session's own code counts", async () => {
      await send();
      const other = createHash("sha256").update("other").digest("hex");
      const [s] = await t.db.select().from(site_sessions);
      await t.db.insert(site_sessions).values({ ...s, id: other });
      expect(
        await verify_code(as_db(t.db), {
          session_id: other,
          code: sent[0],
          now: T0,
        })
      ).toEqual({ state: "none" });
    });
  });

  describe("one change per code", () => {
    test("the open form is spent once, and a second change needs a new code", async () => {
      await send();
      await verify(sent[0]);
      expect(await consume_unlock(as_db(t.db), sid, at(1000))).not.toBeNull();
      expect(await consume_unlock(as_db(t.db), sid, at(1000))).toBeNull();
      expect(await is_unlocked(as_db(t.db), sid, at(1000))).toBe(false);
    });

    test("a refund gives back the code its request claimed and no other: a second code spent meanwhile stays spent", async () => {
      await send();
      await verify(sent[0]);
      const first = await consume_unlock(as_db(t.db), sid, at(1000));
      // another tab asks for a second code, verifies it and spends it
      await send(at(RESEND_MS + 1000));
      await verify(sent[1], at(RESEND_MS + 2000));
      const second = await consume_unlock(
        as_db(t.db),
        sid,
        at(RESEND_MS + 3000)
      );
      expect(first).not.toBeNull();
      expect(second).not.toBeNull();
      expect(second?.id).not.toBe(first?.id);

      // the first request is refused and gives its own code back
      expect(
        await release_unlock(as_db(t.db), first!, at(RESEND_MS + 4000))
      ).toBe(true);
      const rows = await t.db.select().from(site_bank_codes);
      const spent = rows.filter((r) => r.spent_at !== null).map((r) => r.id);
      expect(spent).toEqual([second?.id]);
      // what comes back is the first code, and only that: the session is open
      // on it once, and the second code cannot be used a second time
      expect(
        await consume_unlock(as_db(t.db), sid, at(RESEND_MS + 5000))
      ).toMatchObject({ id: first?.id });
      expect(
        await consume_unlock(as_db(t.db), sid, at(RESEND_MS + 6000))
      ).toBeNull();
    });

    test("with two codes open, a claim spends exactly one, so its refund gives back all it spent", async () => {
      await send();
      await verify(sent[0]);
      // a second verified, unspent code in the same session (a stale tab)
      const [open_one] = await t.db.select().from(site_bank_codes);
      await t.db
        .insert(site_bank_codes)
        .values({ ...open_one, id: crypto.randomUUID() });
      const when = at(RESEND_MS + 3000);

      const a = await consume_unlock(as_db(t.db), sid, when);
      expect(await release_unlock(as_db(t.db), a!, when)).toBe(true);
      const again = await consume_unlock(as_db(t.db), sid, when);
      const b = await consume_unlock(as_db(t.db), sid, when);
      expect([again, b].every(Boolean)).toBe(true);
      expect(again?.id).not.toBe(b?.id);
      expect(await consume_unlock(as_db(t.db), sid, when)).toBeNull();
    });

    test("a refund does nothing once its code is claimed again, expired, or already given back", async () => {
      await send();
      await verify(sent[0]);
      const first = await consume_unlock(as_db(t.db), sid, at(1000));
      expect(await release_unlock(as_db(t.db), first!, at(2000))).toBe(true);
      // given back once: a second refund of the same claim is nothing
      expect(await release_unlock(as_db(t.db), first!, at(2000))).toBe(false);

      // claimed again by another request: the first claim's stamp no longer fits
      const again = await consume_unlock(as_db(t.db), sid, at(3000));
      expect(again?.id).toBe(first?.id);
      expect(await release_unlock(as_db(t.db), first!, at(4000))).toBe(false);
      expect(await is_unlocked(as_db(t.db), sid, at(4000))).toBe(false);

      // its window closed before the refund: it stays spent
      expect(
        await release_unlock(as_db(t.db), again!, at(UNLOCK_MS + 5000))
      ).toBe(false);
    });

    test("two changes at once spend it once", async () => {
      await send();
      await verify(sent[0]);
      const results = await Promise.all([
        consume_unlock(as_db(t.db), sid, at(1000)),
        consume_unlock(as_db(t.db), sid, at(1000)),
      ]);
      expect(results.filter(Boolean)).toHaveLength(1);
    });

    test("with no verified code, nothing is spent", async () => {
      await send();
      expect(await consume_unlock(as_db(t.db), sid, at(1000))).toBeNull();
    });

    test("an unspent open form closes after thirty minutes", async () => {
      await send();
      await verify(sent[0]);
      expect(await is_unlocked(as_db(t.db), sid, at(UNLOCK_MS - 1000))).toBe(
        true
      );
      expect(await is_unlocked(as_db(t.db), sid, at(UNLOCK_MS + 1000))).toBe(
        false
      );
      expect(
        await consume_unlock(as_db(t.db), sid, at(UNLOCK_MS + 1000))
      ).toBeNull();
    });

    test("the codes go with the session", async () => {
      await send();
      await t.db.delete(site_sessions).where(eq(site_sessions.id, sid));
      expect(await t.db.select().from(site_bank_codes)).toHaveLength(0);
    });
  });

  describe("what the page shows", () => {
    test("a fresh session asks; a recent send shows the wait", async () => {
      expect(await step_of(as_db(t.db), sid, T0)).toEqual({
        state: "ask",
        live: false,
        wait_s: 0,
      });
      await send();
      expect(await step_of(as_db(t.db), sid, at(6000))).toEqual({
        state: "ask",
        live: true,
        wait_s: 24,
      });
    });
  });
});

describe("the bank page and its posts for a site session", () => {
  const action = bank_post;
  const loader = bank_page;

  const sid = createHash("sha256").update("tok").digest("hex");
  const site = { id: sid, npo_id: 0, email: "marisol@lanternstreet.org" };

  beforeEach(async () => {
    mails.length = 0;
    fail.mail = false;
    await db().delete(site_bank_codes);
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

  const ctx = (as_site: boolean) => {
    const context = new RouterContextProvider();
    if (as_site) context.set(site_ctx, site as never);
    return context;
  };
  const code_of = async () => {
    const html = await render(mails.at(-1)!.node as never);
    return html.match(/>(\d{6})</)![1];
  };
  const form = (fields: Record<string, string>) =>
    new Request("https://app.test/admin/1/banking/new", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields),
    });
  const act = (fields: Record<string, string>) =>
    (action as any)({ request: form(fields), context: ctx(true) });

  describe("the bank page for a site session", () => {
    it("emails a code to the person's address on arrival, and shows the step", async () => {
      const res: any = await (loader as any)({ context: ctx(true) });
      expect(mails).toHaveLength(1);
      expect(mails[0].to).toEqual([site.email]);
      expect(mails[0].subject).toContain("bank account code");
      expect(res.step).toMatchObject({ state: "ask", email: site.email });
      expect(res.step.wait_s).toBeGreaterThan(0);
      // a reload inside the wait sends nothing more
      await (loader as any)({ context: ctx(true) });
      expect(mails).toHaveLength(1);
    });

    it("hands the page what a Set Default, a Delete or Stripe was doing, only when it is signed for this session", async () => {
      const page = (token: string) =>
        (loader as any)({
          context: ctx(true),
          request: new Request(
            `https://app.test/admin/1/banking/new?finish=${encodeURIComponent(token)}`
          ),
        });

      const asked: any = await page(sign_finish(sid, "delete:30000001"));
      expect(asked.finish).toBe("delete:30000001");
      expect(asked.step).toMatchObject({ state: "ask" });
      // a link made up, or signed for another session, finishes nothing
      expect(
        (await page(sign_finish("another", "delete:30000001"))).finish
      ).toBeNull();
      expect((await page("delete:30000001")).finish).toBeNull();

      // once the code is in, the step is gone and the intent is still there to run
      await (loader as any)({ context: ctx(true) });
      const code = await code_of();
      expect(await act({ intent: "verify", code })).toEqual({ state: "ok" });
      const done: any = await page(sign_finish(sid, "default:30000001"));
      expect(done).toEqual({ step: null, finish: "default:30000001" });
    });

    it("a person with a Better Giving account (no site session) gets no step and no mail", async () => {
      const res: any = await (loader as any)({ context: ctx(false) });
      expect(res).toEqual({ step: null });
      expect(mails).toHaveLength(0);
    });

    it("a wrong code, then the right one, opens the form and the step is gone", async () => {
      await (loader as any)({ context: ctx(true) });
      const code = await code_of();
      const wrong: any = await act({
        intent: "verify",
        code: code === "000000" ? "111111" : "000000",
      });
      expect(wrong).toMatchObject({ state: "wrong", tries_left: 4 });
      expect(await act({ intent: "verify", code })).toEqual({ state: "ok" });
      expect(await is_unlocked(db() as never, sid)).toBe(true);
      expect(
        ((await (loader as any)({ context: ctx(true) })) as any).step
      ).toBeNull();
    });

    it("five wrong codes lock it, and the page then shows only Send a new code", async () => {
      await (loader as any)({ context: ctx(true) });
      const code = await code_of();
      const bad = code === "000000" ? "111111" : "000000";
      let last: any;
      for (let i = 0; i < 5; i++)
        last = await act({ intent: "verify", code: bad });
      expect(last).toEqual({ state: "too_many" });
      expect(await act({ intent: "verify", code })).toEqual({
        state: "too_many",
      });
      const page: any = await (loader as any)({ context: ctx(true) });
      expect(page.step.state).toBe("too_many");
    });

    it("an expired code is answered as expired and a new one is emailed", async () => {
      await (loader as any)({ context: ctx(true) });
      const code = await code_of();
      await db()
        .update(site_bank_codes)
        .set({
          sent_at: new Date(Date.now() - 11 * 60_000).toISOString(),
          expires_at: new Date(Date.now() - 60_000).toISOString(),
        });
      const res: any = await act({ intent: "verify", code });
      expect(res.state).toBe("expired");
      expect(mails).toHaveLength(2);
      expect(await code_of()).not.toBe(code);
    });

    it("a code that could not be emailed is not a code: no wait starts and the next press sends", async () => {
      fail.mail = true;
      const failed: any = await act({ intent: "send" });
      expect(failed).toMatchObject({ sent: false, failed: true });
      expect(await db().select().from(site_bank_codes)).toHaveLength(0);
      fail.mail = false;
      expect(await act({ intent: "send" })).toMatchObject({ sent: true });
      expect(mails).toHaveLength(1);
    });

    it("an expired code whose replacement cannot be emailed says so instead of failing the page", async () => {
      await (loader as any)({ context: ctx(true) });
      const code = await code_of();
      await db()
        .update(site_bank_codes)
        .set({
          sent_at: new Date(Date.now() - 11 * 60_000).toISOString(),
          expires_at: new Date(Date.now() - 60_000).toISOString(),
        });
      fail.mail = true;
      const res: any = await act({ intent: "verify", code });
      expect(res).toMatchObject({ state: "expired", failed: true });
    });

    it("a wrong entry after the wait reruns the page without emailing a new code over the one in hand", async () => {
      await (loader as any)({ context: ctx(true) });
      await db()
        .update(site_bank_codes)
        .set({
          sent_at: new Date(Date.now() - 40_000).toISOString(),
        });
      await act({ intent: "verify", code: "000000" });
      await (loader as any)({ context: ctx(true) });
      expect(mails).toHaveLength(1);
    });

    it("asking for another code inside thirty seconds is turned down", async () => {
      await (loader as any)({ context: ctx(true) });
      const res: any = await act({ intent: "send" });
      expect(res.sent).toBe(false);
      expect(res.wait_s).toBeGreaterThan(0);
      expect(mails).toHaveLength(1);
    });

    it("the code is in the mail and nowhere in an answer", async () => {
      const page: any = await (loader as any)({ context: ctx(true) });
      const code = await code_of();
      const answers = [
        page,
        await act({ intent: "send" }),
        await act({ intent: "verify", code: "999999" }),
      ];
      expect(JSON.stringify(answers)).not.toContain(code);
    });

    it("a form post with no site session is refused", async () => {
      const res: any = await (action as any)({
        request: form({ intent: "send" }),
        context: ctx(false),
      });
      expect(res.init?.status ?? res.status).toBeGreaterThanOrEqual(400);
      expect(mails).toHaveLength(0);
    });
  });

  describe("filing a bank account as a site session", () => {
    /** the private store `.env.test`'s token names */
    const STORE = "https://testprivate.private.blob.vercel-storage.com";
    const mine = () => `${STORE}/docs/${site_user_id(site)}/statement-abc.pdf`;

    /** the emailed code, sent and entered right */
    const unlock = async () => {
      let code = "";
      await send_code(db() as never, {
        session_id: sid,
        mail: async (c) => {
          code = c;
        },
      });
      expect(
        await verify_code(db() as never, { session_id: sid, code })
      ).toEqual({ state: "ok" });
    };
    /** the post that files a new account, as the layout leaves the request */
    const file = (recipient: string, statement = mine()) => {
      const context = ctx(true);
      context.set(admin_ctx, site.npo_id);
      context.set(mock_user_ctx, { id: site_user_id(site) } as never);
      return (action as any)({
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

    beforeEach(async () => {
      await db().delete(banking_apps);
      await unlock();
    });

    it("a post refused on the way leaves the code valid: a statement that is not the member's own", async () => {
      const res = await file("40000001", `${STORE}/docs/someone-else/s.pdf`);
      expect(status_of(res)).toBe(400);
      expect(await is_unlocked(db() as never, sid)).toBe(true);
    });

    it("... a recipient already on file for another nonprofit", async () => {
      const other = await seed_npo(db(), {
        slug: "o",
        registration_number: "EIN-O",
      });
      await bapp_put(db() as never, { ...row("40000001"), npo_id: other.id });

      expect(status_of(await file("40000001"))).toBe(409);
      expect(await is_unlocked(db() as never, sid)).toBe(true);
    });

    it("... the ten-account cap", async () => {
      for (let i = 0; i < 10; i++) {
        await bapp_put(db() as never, {
          ...row(`3000000${i}`),
          npo_id: site.npo_id,
        });
      }
      expect(status_of(await file("40000001"))).toBe(400);
      expect(await is_unlocked(db() as never, sid)).toBe(true);
    });

    it("a post that files the account spends the code, and the next post is refused", async () => {
      expect(status_of(await file("40000001"))).toBe(302);
      expect((await bapp_get("40000001"))?.npo_id).toBe(site.npo_id);
      expect(await is_unlocked(db() as never, sid)).toBe(false);

      expect(status_of(await file("40000002"))).toBe(403);
      expect(await bapp_get("40000002")).toBeFalsy();
    });

    it("two posts racing for one code file one account", async () => {
      const both = await Promise.all([file("40000001"), file("40000002")]);

      expect(both.map(status_of).sort()).toEqual([302, 403]);
      const filed = (await bapp_get("40000001")) ? 1 : 0;
      expect(filed + ((await bapp_get("40000002")) ? 1 : 0)).toBe(1);
    });

    it("a retried submit of an account already on file succeeds and gives the code back", async () => {
      await bapp_put(db() as never, {
        ...row("40000001"),
        npo_id: site.npo_id,
      });

      expect(status_of(await file("40000001"))).toBe(302);
      expect(await is_unlocked(db() as never, sid)).toBe(true);
    });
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
  const verify_code_for = async (session_id: string) => {
    let code = "";
    await send_code(db() as never, {
      session_id,
      mail: async (c) => {
        code = c;
      },
    });
    await verify_code(db() as never, { session_id, code });
  };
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

    it("sends a site session with no code through the code step, carrying that it was connecting Stripe", async () => {
      const m = await listed();
      const res = await start(m.npo.id, m.cookie);
      expect(res.status).toBe(302);
      expect(location(res).pathname).toBe(`/admin/${m.npo.id}/banking/new`);
      expect(read_finish(m.id, location(res).searchParams.get("finish"))).toBe(
        "stripe"
      );
    });

    it("sends it on to Stripe once the code is verified, as its own stand-in user", async () => {
      const m = await listed();
      await verify_code_for(m.id);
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
      await verify_code_for(m.id);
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

    it("leaves an account as it was: staff go straight on, with no code", async () => {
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

    it("connects for a site session whose code is verified, and spends the code with the connect", async () => {
      const m = await listed();
      await verify_code_for(m.id);

      const res = await call_back(
        state_for(m.npo.id, site_user_id({ id: m.id })),
        m.cookie
      );

      expect(location(res).searchParams.get("stripe_connect")).toBe(
        "connected"
      );
      expect(await held(m.npo.id)).toBe("acct_site_1");
      expect(await is_unlocked(db() as never, m.id)).toBe(false);
    });

    it("connects nothing with no code verified", async () => {
      const m = await listed();
      const res = await call_back(
        state_for(m.npo.id, site_user_id({ id: m.id })),
        m.cookie
      );
      expect(location(res).searchParams.get("stripe_connect_reason")).toBe(
        "forbidden"
      );
      expect(await held(m.npo.id)).toBeNull();
    });

    it("a connect that does not land leaves the code valid", async () => {
      const m = await listed();
      await verify_code_for(m.id);
      // the account is already another nonprofit's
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
      expect(await is_unlocked(db() as never, m.id)).toBe(true);
    });

    it("refuses a state someone else started, and another nonprofit's", async () => {
      const m = await listed();
      await verify_code_for(m.id);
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
      expect(await is_unlocked(db() as never, m.id)).toBe(true);
    });

    it("leaves an account as it was: staff connect with no code", async () => {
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
    const STORE = "https://testprivate.private.blob.vercel-storage.com";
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

  describe("what the code step hands the page, and the pieces behind it", () => {
    it("a spent code can be given back, once, and only if one was spent", async () => {
      const m = await listed();
      await verify_code_for(m.id);
      const claim = await consume_unlock(db() as never, m.id);
      expect(claim).not.toBeNull();
      expect(await is_unlocked(db() as never, m.id)).toBe(false);
      expect(await release_unlock(db() as never, claim!)).toBe(true);
      expect(await is_unlocked(db() as never, m.id)).toBe(true);
      expect(await release_unlock(db() as never, claim!)).toBe(false);
    });

    it("names the two posts of a bank account's own pages and nothing else under banking", () => {
      expect(bank_post_of(7, "/admin/7/banking/30000001")).toEqual({
        kind: "default",
        bank_id: "30000001",
      });
      expect(bank_post_of(7, "/admin/7/banking/30000001/delete")).toEqual({
        kind: "delete",
        bank_id: "30000001",
      });
      for (const other of [
        "/admin/7/banking/new",
        "/admin/7/banking",
        "/admin/8/banking/30000001",
        "/admin/7/banking/30000001/more",
        "/admin/7/banking/abc",
      ]) {
        expect(bank_post_of(7, other), other).toBeNull();
      }
    });

    it("a signed intent is good for its own session until it runs out, and for nothing else", () => {
      const now = new Date("2026-12-07T12:00:00Z");
      const token = sign_finish("s1", "delete:30000001", now);
      expect(read_finish("s1", token, now)).toBe("delete:30000001");
      expect(read_finish("s2", token, now)).toBeNull();
      expect(
        read_finish("s1", token, new Date(now.getTime() + UNLOCK_MS + 1))
      ).toBeNull();
      expect(read_finish("s1", "delete:30000001", now)).toBeNull();
      expect(
        read_finish("s1", sign_finish("s1", "nuke:1", now), now)
      ).toBeNull();
      expect(read_finish("s1", null, now)).toBeNull();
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

  describe("a test site at its own origin", () => {
    const OVER = "https://demo.example.test";
    /** the site answers discovery at OVER only; asking ORIGIN is a failure */
    const site_at_over = (asked: string[]) =>
      (async (input: RequestInfo | URL) => {
        const url = String(input);
        asked.push(url);
        if (url !== `${OVER}/.well-known/openid-configuration`) {
          return new Response("", { status: 404 });
        }
        return Response.json({
          issuer: OVER,
          authorization_endpoint: `${OVER}/oauth/authorize`,
          token_endpoint: `${OVER}/oauth/token`,
          jwks_uri: `${OVER}/oauth/jwks`,
          code_challenge_methods_supported: ["S256"],
        });
      }) as typeof fetch;
    const begin = (f: typeof fetch) =>
      begin_sign_in(
        { db: as_db(t.db), base_url: BASE, fetch: f },
        {
          label: LABEL,
          next: null,
          url: new URL(`${BASE}/auth/site/${LABEL}`),
        }
      );

    afterEach(() => vi.unstubAllEnvs());

    test("outside production the override is the site's origin, for discovery and its endpoints", async () => {
      vi.stubEnv("STAGE", "staging");
      vi.stubEnv(
        "HOSTED_SITE_ORIGIN_OVERRIDES",
        `other=https://x.test,${LABEL}=${OVER}`
      );
      const asked: string[] = [];
      const begun = await begin(site_at_over(asked));
      expect(asked).toEqual([`${OVER}/.well-known/openid-configuration`]);
      if (begun.kind !== "redirect") throw new Error(begun.kind);
      expect(new URL(begun.to).origin).toBe(OVER);
    });

    test("production ignores it, whatever it holds", async () => {
      vi.stubEnv("STAGE", "production");
      vi.stubEnv("HOSTED_SITE_ORIGIN_OVERRIDES", `${LABEL}=${OVER}`);
      const asked: string[] = [];
      const begun = await begin(site_at_over(asked));
      expect(asked).toEqual([`${ORIGIN}/.well-known/openid-configuration`]);
      expect(begun.kind).toBe("failed");
    });

    test.each([
      "garbage",
      `${LABEL}=not a url`,
      `${LABEL}=http://plain.test`,
      `=${OVER}`,
    ])("a malformed value (%s) is ignored", async (value) => {
      vi.stubEnv("STAGE", "staging");
      vi.stubEnv("HOSTED_SITE_ORIGIN_OVERRIDES", value);
      const asked: string[] = [];
      await begin(site_at_over(asked));
      expect(asked).toEqual([`${ORIGIN}/.well-known/openid-configuration`]);
    });
  });
});
