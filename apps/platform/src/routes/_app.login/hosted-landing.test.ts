import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { doc_args } from "#/__tests__/fixtures/route-args";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const session = vi.hoisted(() => ({ user: undefined as object | undefined }));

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
  get_session: vi.fn(async () => session),
  request_password_reset: vi.fn(),
}));
vi.mock("#/.server/auth/login-link", () => ({
  check_email_url: vi.fn(() => "/check-email"),
  request_login_link: vi.fn(),
}));
vi.mock("#/.server/toast", () => ({ dataWithError: vi.fn() }));
vi.mock("#/errors/report", () => ({ report_error: vi.fn() }));

import { eq } from "drizzle-orm";
import { seed_npo, seed_user } from "#/__tests__/fixtures/funds";
import { put_members } from "$/partner/members";
import { user as user_table } from "$/pg/schema/auth";
import { hosted_sites } from "$/pg/schema/hosted-sites";
import { npos } from "$/pg/schema/npo";
import { partner_members } from "$/pg/schema/partner";
import { user_npo_memberships } from "$/pg/schema/user";
import { create_test_db } from "$/pg/test-utils/pglite";
import { loader } from "./route";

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

const landing = async (user: object) => {
  session.user = user;
  const res = (await loader(
    doc_args(new Request("https://app.test/login")) as never
  ).catch((e: unknown) => e)) as Response;
  return res.headers.get("location");
};

async function hosted_npo() {
  const db = test_db.current!.db;
  const npo = await seed_npo(db, {
    slug: "hope-water",
    registration_number: "EIN-HL",
  });
  await db
    .insert(hosted_sites)
    .values({ npo_id: npo.id, label: "hope-water", state: "live" });
  return npo;
}

const verified = async (email: string) => {
  const db = test_db.current!.db;
  const u = await seed_user(db, email);
  await db
    .update(user_table)
    .set({ emailVerified: true })
    .where(eq(user_table.id, u.id));
  return { id: u.id, role: "user" };
};

describe("an account signed in when the site sends them back", () => {
  const load = async (query: string) => {
    session.user = { id: "u-1", role: "user" };
    return loader(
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
    const npo = await hosted_npo();
    const jane = await verified("jane@hope.test");
    await put_members(test_db.current!.db as never, npo.id, 1, [
      { email: "jane@hope.test", money: true },
    ]);

    expect(await landing(jane)).toBe(`/admin/${npo.id}/dashboard`);
  });

  it("a person the list dropped goes to the marketplace, whatever row they hold", async () => {
    const db = test_db.current!.db;
    const npo = await hosted_npo();
    const jane = await verified("jane@hope.test");
    await db
      .insert(user_npo_memberships)
      .values({ user_id: jane.id, npo_id: npo.id });
    await put_members(db as never, npo.id, 1, [
      { email: "someone@hope.test", money: true },
    ]);

    expect(await landing(jane)).toBe("/marketplace");
  });
});
