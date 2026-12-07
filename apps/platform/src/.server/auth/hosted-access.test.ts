import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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
  get_session: vi.fn(async () => ({ user: current.user })),
  to_auth: vi.fn(),
}));
vi.mock("./auth", () => ({ auth: { api: { getSession: vi.fn() } } }));

import { eq } from "drizzle-orm";
import { RouterContextProvider } from "react-router";
import { seed_npo, seed_user } from "#/__tests__/fixtures/funds";
import { put_members } from "$/partner/members";
import { is_npo_member } from "$/pg/queries/doc-holders";
import { npo_owned_by_regnum } from "$/pg/queries/npo";
import {
  npo_admin_member,
  npo_admins,
  user_npos,
  userxnpo_update,
} from "$/pg/queries/user";
import { user as user_table } from "$/pg/schema/auth";
import { hosted_sites } from "$/pg/schema/hosted-sites";
import { npos } from "$/pg/schema/npo";
import { partner_members } from "$/pg/schema/partner";
import { user_npo_memberships } from "$/pg/schema/user";
import { create_test_db } from "$/pg/test-utils/pglite";
import { admin_checks } from "../utils";
import { npo_admin_mdlwr, user_ctx } from "./middleware";

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

beforeEach(async () => {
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
    await put_members(db(), npo.id, 1, ["jane@hope.test"]);

    expect(await mdlwr(jane, npo.id)).toBe(200);
    expect(await npo_admin_member(jane.id, npo.id)).toBe(true);
    current.user = jane;
    expect(await checks(npo.id)).toBe(200);
  });

  it("matches the email whatever its case", async () => {
    const npo = await nonprofit(true);
    const jane = await person("Jane@Hope.test");
    await put_members(db(), npo.id, 1, ["jane@hope.test"]);
    expect(await mdlwr(jane, npo.id)).toBe(200);
  });

  it("refuses the same email when it is not verified", async () => {
    const npo = await nonprofit(true);
    const jane = await person("jane@hope.test", false);
    await put_members(db(), npo.id, 1, ["jane@hope.test"]);

    expect(await mdlwr(jane, npo.id)).toBe(403);
    expect(await npo_admin_member(jane.id, npo.id)).toBe(false);
    expect(await user_npos(jane.id)).toEqual([]);
    current.user = jane;
    expect(await checks(npo.id)).toBe(403);
  });

  it("loses access on the next request once the list drops them", async () => {
    const npo = await nonprofit(true);
    const jane = await person("jane@hope.test");
    await put_members(db(), npo.id, 1, ["jane@hope.test"]);
    expect(await mdlwr(jane, npo.id)).toBe(200);

    await put_members(db(), npo.id, 2, ["someone@hope.test"]);

    expect(await mdlwr(jane, npo.id)).toBe(403);
    expect(await user_npos(jane.id)).toEqual([]);
  });

  it("is judged by the email the person has now", async () => {
    const npo = await nonprofit(true);
    const jane = await person("jane@hope.test");
    await put_members(db(), npo.id, 1, ["jane@hope.test"]);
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
    await put_members(db(), npo.id, 1, ["jane@hope.test"]);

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

  it("keeps a listed person's alert choices from their membership row", async () => {
    const npo = await nonprofit(true);
    const jane = await person("jane@hope.test");
    await db()
      .insert(user_npo_memberships)
      .values({ user_id: jane.id, npo_id: npo.id, alert_banking: true });
    await put_members(db(), npo.id, 1, ["jane@hope.test"]);

    expect(await user_npos(jane.id)).toEqual([
      { id: npo.id, alert_pref: { banking: true, donation: false } },
    ]);
  });
});

describe("what the list does not change", () => {
  it("a nonprofit with no site keeps going by membership rows, whatever a partner's list says", async () => {
    const npo = await nonprofit(false);
    const member = await person("member@plain.test");
    const listed = await person("listed@plain.test");
    await hold(member.id, npo.id);
    await put_members(db(), npo.id, 1, ["listed@plain.test"]);

    expect(await mdlwr(member, npo.id)).toBe(200);
    expect(await mdlwr(listed, npo.id)).toBe(403);
  });

  it("platform staff get in anywhere", async () => {
    const npo = await nonprofit(true);
    const staff = await person("staff@bg.test", true, "admin");
    await put_members(db(), npo.id, 1, ["jane@hope.test"]);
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
    await put_members(db(), hosted.id, 1, ["jane@hope.test"]);
    await put_members(db(), hosted_removed.id, 1, ["other@hope.test"]);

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
  it("are the list's verified people, not the membership rows", async () => {
    const npo = await nonprofit(true);
    const kept = await person("kept@hope.test");
    const dropped = await person("dropped@hope.test");
    await person("added@hope.test");
    const unverified = await person("unverified@hope.test", false);
    await hold(kept.id, npo.id);
    await hold(dropped.id, npo.id);
    await put_members(db(), npo.id, 1, [
      "kept@hope.test",
      "added@hope.test",
      "unverified@hope.test",
    ]);

    const emails = (await npo_admins(npo.id)).map((a) => a.email).sort();

    expect(emails).toEqual(["added@hope.test", "kept@hope.test"]);
    expect(unverified).toBeTruthy();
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
    await put_members(db(), hosted.id, 1, ["jane@hope.test"]);

    expect(await is_npo_member(jane.id, [hosted.id])).toBe(true);
    expect(await is_npo_member(jane.id, [plain.id])).toBe(true);
    await put_members(db(), hosted.id, 2, []);
    expect(await is_npo_member(jane.id, [hosted.id])).toBe(false);
  });
});

describe("alert choices of a person who reaches a nonprofit by its list", () => {
  const rows = (user_id: string) =>
    db()
      .select()
      .from(user_npo_memberships)
      .where(eq(user_npo_memberships.user_id, user_id));

  it("saving makes their row, and the choices read back", async () => {
    const npo = await nonprofit(true);
    const jane = await person("jane@hope.test");
    await put_members(db(), npo.id, 1, ["jane@hope.test"]);

    await userxnpo_update(db() as never, npo.id, jane.id, {
      alert_pref: { banking: true, donation: false },
    });

    expect(await user_npos(jane.id)).toEqual([
      { id: npo.id, alert_pref: { banking: true, donation: false } },
    ]);
    await userxnpo_update(db() as never, npo.id, jane.id, {
      alert_pref: { banking: false, donation: true },
    });
    expect(await rows(jane.id)).toHaveLength(1);
    expect((await user_npos(jane.id))[0].alert_pref).toEqual({
      banking: false,
      donation: true,
    });
  });

  it("the row grants nothing: once the list drops them they have no access and no row counts", async () => {
    const npo = await nonprofit(true);
    const jane = await person("jane@hope.test");
    await put_members(db(), npo.id, 1, ["jane@hope.test"]);
    await userxnpo_update(db() as never, npo.id, jane.id, {
      alert_pref: { banking: true, donation: true },
    });

    await put_members(db(), npo.id, 2, ["someone@hope.test"]);

    expect(await mdlwr(jane, npo.id)).toBe(403);
    expect(await user_npos(jane.id)).toEqual([]);
    expect((await npo_admins(npo.id)).map((a) => a.email)).toEqual([]);
  });

  it("a person who cannot reach the nonprofit gets no row from saving", async () => {
    const hosted = await nonprofit(true);
    const plain = await nonprofit(false);
    const stranger = await person("stranger@x.test");
    await put_members(db(), hosted.id, 1, ["jane@hope.test"]);

    for (const id of [hosted.id, plain.id]) {
      await userxnpo_update(db() as never, id, stranger.id, {
        alert_pref: { banking: true, donation: true },
      });
    }

    expect(await rows(stranger.id)).toEqual([]);
  });

  it("a member who was removed cannot make themselves a row by saving", async () => {
    const plain = await nonprofit(false);
    const hosted = await nonprofit(true);
    const gone = await person("gone@x.test");
    await hold(gone.id, plain.id);
    await hold(gone.id, hosted.id);
    await db()
      .delete(user_npo_memberships)
      .where(eq(user_npo_memberships.user_id, gone.id));

    for (const id of [plain.id, hosted.id]) {
      await userxnpo_update(db() as never, id, gone.id, {
        alert_pref: { banking: true, donation: true },
      });
    }

    expect(await rows(gone.id)).toEqual([]);
    expect(await mdlwr(gone, plain.id)).toBe(403);
  });

  it("changes one choice and leaves the other, or nothing at all", async () => {
    const npo = await nonprofit(true);
    const jane = await person("jane@hope.test");
    await put_members(db(), npo.id, 1, ["jane@hope.test"]);
    await userxnpo_update(db() as never, npo.id, jane.id, {
      alert_pref: { banking: true, donation: true },
    });

    await userxnpo_update(db() as never, npo.id, jane.id, {
      alert_pref: { banking: false } as never,
    });
    await userxnpo_update(db() as never, npo.id, jane.id, {});

    expect((await rows(jane.id))[0]).toMatchObject({
      alert_banking: false,
      alert_donation: true,
    });
  });

  it("an ordinary member's update still lands on their row", async () => {
    const npo = await nonprofit(false);
    const member = await person("member@plain.test");
    await hold(member.id, npo.id);
    await userxnpo_update(db() as never, npo.id, member.id, {
      alert_pref: { banking: true, donation: false },
    });
    expect((await rows(member.id))[0]).toMatchObject({
      alert_banking: true,
      alert_donation: false,
    });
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
    await put_members(db(), npo.id, 1, ["jane@hope.test"]);
    expect((await owned(npo))?.id).toBe(npo.id);
  });

  it("an empty list, or a list for a nonprofit with no site, owns nothing", async () => {
    const hosted = await nonprofit(true);
    const plain = await nonprofit(false);
    await put_members(db(), hosted.id, 1, []);
    await put_members(db(), plain.id, 1, ["jane@x.test"]);
    expect(await owned(hosted)).toBeUndefined();
    expect(await owned(plain)).toBeUndefined();
  });
});
