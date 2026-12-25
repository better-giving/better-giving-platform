import { render } from "react-email";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  handle_banking_approved,
  handle_banking_new_account,
  handle_banking_rejected,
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
  consume: (await import("$/auth/rate-limit")).consume,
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
vi.mock("@/errors/report", () => ({ report_error: vi.fn() }));

import { eq } from "drizzle-orm";
import { loader as login_loader } from "#/routes/_app.login/route";
import { seed_npo, seed_user } from "$/__tests__/fixtures/funds";
import { doc_args } from "$/__tests__/fixtures/route-args";
import { put_members } from "$/partner/members";
import { db as route_db } from "$/pg/db";
import { is_npo_member } from "$/pg/queries/doc-holders";
import { npo_owned_by_regnum } from "$/pg/queries/npo";
import { npo_admin_member, npo_admins, user_npos } from "$/pg/queries/user";
import { user as user_table } from "$/pg/schema/auth";
import { hosted_sites } from "$/pg/schema/hosted-sites";
import { npos } from "$/pg/schema/npo";
import { partner_members } from "$/pg/schema/partner";
import { user_invites, user_npo_memberships } from "$/pg/schema/user";
import { create_test_db } from "$/pg/test-utils/pglite";
import { admin_checks } from "../utils";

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

/** the admin api checks' answer for `current.user`: the status, or 200 */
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

    current.user = jane;
    expect(await checks(npo.id)).toBe(403);
    expect(await user_npos(jane.id)).toEqual([]);
    expect((await npo_admins(npo.id)).map((a) => a.email)).toEqual([]);

    await put_members(route_db, npo.id, 2, [
      { email: "jane@hope.test", money: true },
    ]);
    expect(await checks(npo.id)).toBe(200);
  });

  it("matches the email whatever its case", async () => {
    const npo = await nonprofit(true);
    const jane = await person("Jane@Hope.test");
    await put_members(route_db, npo.id, 1, [
      { email: "jane@hope.test", money: true },
    ]);
    current.user = jane;
    expect(await checks(npo.id)).toBe(200);
  });

  it("refuses the same email when it is not verified", async () => {
    const npo = await nonprofit(true);
    const jane = await person("jane@hope.test", false);
    await put_members(route_db, npo.id, 1, [
      { email: "jane@hope.test", money: true },
    ]);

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
    current.user = jane;
    expect(await checks(npo.id)).toBe(200);

    await put_members(route_db, npo.id, 2, [
      { email: "someone@hope.test", money: true },
    ]);

    expect(await checks(npo.id)).toBe(403);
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
    current.user = jane;
    expect(await checks(npo.id)).toBe(403);
  });

  it("before any list arrives, a membership row decides", async () => {
    const npo = await nonprofit(true);
    const member = await person("member@hope.test");
    const other = await person("other@hope.test");
    await hold(member.id, npo.id);

    current.user = member;
    expect(await checks(npo.id)).toBe(200);
    current.user = other;
    expect(await checks(npo.id)).toBe(403);
    expect((await user_npos(member.id)).map((x) => x.id)).toEqual([npo.id]);
  });

  it("once a list is stored, a membership row alone gets 403", async () => {
    const npo = await nonprofit(true);
    const member = await person("member@hope.test");
    await hold(member.id, npo.id);
    await put_members(route_db, npo.id, 1, [
      { email: "jane@hope.test", money: true },
    ]);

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
    current.user = member;
    expect(await checks(npo.id)).toBe(403);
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
    current.user = member;
    expect(await checks(npo.id)).toBe(403);
    expect(await user_npos(member.id)).toEqual([]);

    await put_members(db() as never, npo.id, 1, [
      { email: "ada@hope.test", money: true },
    ]);
    expect(await checks(npo.id)).toBe(403);

    await open(npo.id);
    expect(await checks(npo.id)).toBe(200);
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

    current.user = member;
    expect(await checks(npo.id)).toBe(200);
    current.user = listed;
    expect(await checks(npo.id)).toBe(403);
  });

  it("platform staff get in anywhere", async () => {
    const npo = await nonprofit(true);
    const staff = await person("staff@bg.test", true, "admin");
    await put_members(route_db, npo.id, 1, [
      { email: "jane@hope.test", money: true },
    ]);
    current.user = staff;
    expect(await checks(npo.id)).toBe(200);
  });
});

describe("the org switcher and the landing agree with the admin api checks", () => {
  it("a listed person's nonprofits are those the admin api checks let them open", async () => {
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
    current.user = jane;
    const opened: number[] = [];
    for (const id of [hosted.id, hosted_removed.id, plain.id]) {
      if ((await checks(id)) === 200) opened.push(id);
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
      // the period keeps the footer's "team for <name> on" from matching
      expect(text).toContain(`for ${npo.name}.`);
    }
  );

  it.each([
    ["filed from the banking page", true],
    ["accepted with the application", undefined],
  ])(
    "the added notice for an account %s says staff review it: %s",
    async (_, under_review) => {
      const npo = await nonprofit(true);
      await put_members(db(), npo.id, 1, [
        { email: "money@hope.test", money: true },
      ]);
      const mail = vi.mocked(send_email_or_throw);
      mail.mockClear();

      await handle_banking_new_account({
        npo_id: npo.id,
        bank_id: "10001",
        bank_summary: "USD account ending in 1234",
        under_review,
      });

      const { node } = mail.mock.calls[0]![0];
      const text = await render(node as never, { plainText: true });
      expect(text.includes("staff review the account before any payout")).toBe(
        under_review === true
      );
    }
  );

  it.each([
    ["approved", handle_banking_approved, []],
    ["rejected", handle_banking_rejected, ["Reason: Statement is unreadable"]],
  ] as const)(
    "tells the money team which account was %s",
    async (verdict, send, reason_lines) => {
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
        ...(verdict === "rejected" && {
          rejection_reason: "Statement is unreadable",
        }),
      });

      expect(mail).toHaveBeenCalledOnce();
      const { node, to } = mail.mock.calls[0]![0];
      expect(to).toEqual(["money@hope.test"]);
      const text = await render(node as never, { plainText: true });
      expect(text).toContain(
        `UPDATE: USD account ending in 1234 has been ${verdict}.`
      );
      for (const line of reason_lines) expect(text).toContain(line);
    }
  );

  describe("when a bank change notice says it happened", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it.each([
      [
        "today, on the same Pacific day though UTC has turned over",
        "2026-12-09T23:30:00.000Z",
        "2026-12-10T07:30:00.000Z",
        "This happened today, December 9, 2026, at 3:30 PM Pacific Time.",
      ],
      [
        "on its date, the next Pacific day though UTC has not turned over",
        "2026-12-10T07:30:00.000Z",
        "2026-12-10T08:30:00.000Z",
        "This happened on December 9, 2026, at 11:30 PM Pacific Time.",
      ],
    ])("%s", async (_, changed_at, sent_at, sentence) => {
      const npo = await nonprofit(true);
      await put_members(db(), npo.id, 1, [
        { email: "money@hope.test", money: true },
      ]);
      const mail = vi.mocked(send_email_or_throw);
      mail.mockClear();
      // held through the render, which is when the mail reads the clock
      vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(sent_at) });

      await handle_banking_new_account({ npo_id: npo.id, changed_at });

      const { node } = mail.mock.calls[0]![0];
      const text = await render(node as never, { plainText: true });
      expect(text).toContain(sentence);
    });
  });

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
