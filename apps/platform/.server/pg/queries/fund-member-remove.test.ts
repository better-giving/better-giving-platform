import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import type { TestDb } from "../test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));

vi.mock("../db", () => ({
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

import { eq } from "drizzle-orm";
import { seed_fund, seed_npo, seed_user } from "#/__tests__/fixtures/funds";
import { user } from "../schema/auth";
import { fund_members, funds } from "../schema/fund";
import { npos } from "../schema/npo";
import { create_test_db } from "../test-utils/pglite";
import {
  fund_delete,
  fund_member_remove,
  fund_members_get,
  npo_set_featured_fund,
} from "./fund";

const db = () => test_db.current!.db;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  await db().delete(fund_members);
  await db().delete(funds);
  await db().delete(npos);
  await db().delete(user);
});

describe("fund_member_remove", () => {
  test("drops the member and returns the fund-member-removed payload naming that nonprofit", async () => {
    const creator = await seed_user(db(), "ada@test.com");
    const staying = await seed_npo(db(), {
      name: "Stays",
      registration_number: "EIN-STAYS",
    });
    const leaving = await seed_npo(db(), {
      name: "Leaves",
      registration_number: "EIN-LEAVES",
    });
    await seed_fund(db(), {
      id: "fund-1",
      name: "Ocean Fund",
      npo_owner: null,
      creator_id: creator.id,
      members: [staying.id, leaving.id],
    });

    const removed = await fund_member_remove("fund-1", leaving.id);

    expect(removed).toEqual({
      fund_id: "fund-1",
      creator_id: creator.id,
      creator_name: "Ocean Fund",
      npo_id: leaving.id,
    });
    expect(await fund_members_get("fund-1")).toEqual([staying.id]);
  });

  test("deactivates the fund when the last member leaves, and only then", async () => {
    const creator = await seed_user(db(), "ada@test.com");
    const a = await seed_npo(db(), { name: "A", registration_number: "EIN-A" });
    const b = await seed_npo(db(), { name: "B", registration_number: "EIN-B" });
    await seed_fund(db(), {
      id: "fund-2",
      name: "Reef Fund",
      npo_owner: null,
      creator_id: creator.id,
      members: [a.id, b.id],
    });
    const active = async () =>
      (await db().select().from(funds).where(eq(funds.id, "fund-2")))[0].active;

    await fund_member_remove("fund-2", a.id);
    expect(await active()).toBe(true);

    await fund_member_remove("fund-2", b.id);
    expect(await active()).toBe(false);
  });

  test("a repeated leave removes nothing and returns no payload, so nothing is announced twice", async () => {
    const creator = await seed_user(db(), "ada@test.com");
    const a = await seed_npo(db(), { name: "A", registration_number: "EIN-A" });
    const b = await seed_npo(db(), { name: "B", registration_number: "EIN-B" });
    await seed_fund(db(), {
      id: "fund-3",
      name: "Kelp Fund",
      npo_owner: null,
      creator_id: creator.id,
      members: [a.id, b.id],
    });

    expect(await fund_member_remove("fund-3", a.id)).toBeDefined();
    expect(await fund_member_remove("fund-3", a.id)).toBeUndefined();
    expect(await fund_members_get("fund-3")).toEqual([b.id]);
  });

  test("clears the leaver's star on the campaign it left, and no other nonprofit's", async () => {
    const creator = await seed_user(db(), "ada@test.com");
    const a = await seed_npo(db(), { name: "A", registration_number: "EIN-A" });
    const b = await seed_npo(db(), { name: "B", registration_number: "EIN-B" });
    await seed_fund(db(), {
      id: "fund-8",
      name: "Tide Fund",
      npo_owner: null,
      creator_id: creator.id,
      members: [a.id, b.id],
    });
    await db()
      .update(npos)
      .set({ featured_fund_id: "fund-8" })
      .where(eq(npos.id, a.id));
    await db()
      .update(npos)
      .set({ featured_fund_id: "fund-8" })
      .where(eq(npos.id, b.id));
    const star = async (id: number) =>
      (await db().select().from(npos).where(eq(npos.id, id)))[0]
        .featured_fund_id;

    await fund_member_remove("fund-8", a.id);

    expect(await star(a.id)).toBeNull();
    expect(await star(b.id)).toBe("fund-8");
  });
});

describe("npo_set_featured_fund", () => {
  test("a star on a campaign deleted before the update answers like a star by a non-member, and writes nothing", async () => {
    const creator = await seed_user(db(), "ada@test.com");
    const a = await seed_npo(db(), { name: "A", registration_number: "EIN-A" });
    const outsider = await seed_npo(db(), {
      name: "Out",
      registration_number: "EIN-OUT",
    });
    await seed_fund(db(), {
      id: "fund-6",
      name: "fund-6",
      npo_owner: null,
      creator_id: creator.id,
      members: [a.id],
    });
    await seed_fund(db(), {
      id: "fund-7",
      name: "fund-7",
      npo_owner: null,
      creator_id: creator.id,
      members: [a.id],
    });
    await db()
      .update(npos)
      .set({ featured_fund_id: "fund-7" })
      .where(eq(npos.id, a.id));
    const star = async (id: number) =>
      (await db().select().from(npos).where(eq(npos.id, id)))[0]
        .featured_fund_id;

    const non_member = await npo_set_featured_fund(outsider.id, "fund-6", true);
    await fund_delete("fund-6");
    const deleted = await npo_set_featured_fund(a.id, "fund-6", true);

    expect(non_member).toBeNull();
    expect(deleted).toBe("fund-7");
    expect(await star(a.id)).toBe("fund-7");
    expect(await star(outsider.id)).toBeNull();
  });
});

describe("fund_delete", () => {
  test("removes the campaign and its memberships, clears the star of every nonprofit that featured it, and leaves another campaign's star", async () => {
    const creator = await seed_user(db(), "ada@test.com");
    const a = await seed_npo(db(), { name: "A", registration_number: "EIN-A" });
    const b = await seed_npo(db(), { name: "B", registration_number: "EIN-B" });
    for (const id of ["fund-4", "fund-5"]) {
      await seed_fund(db(), {
        id,
        name: id,
        npo_owner: null,
        creator_id: creator.id,
        members: [a.id, b.id],
      });
    }
    await db()
      .update(npos)
      .set({ featured_fund_id: "fund-4" })
      .where(eq(npos.id, a.id));
    await db()
      .update(npos)
      .set({ featured_fund_id: "fund-5" })
      .where(eq(npos.id, b.id));

    await fund_delete("fund-4");

    expect(
      await db().select().from(funds).where(eq(funds.id, "fund-4"))
    ).toEqual([]);
    expect(await fund_members_get("fund-4")).toEqual([]);
    const star = async (id: number) =>
      (await db().select().from(npos).where(eq(npos.id, id)))[0]
        .featured_fund_id;
    expect(await star(a.id)).toBeNull();
    expect(await star(b.id)).toBe("fund-5");
  });

  test("deleting a campaign nobody featured, or one that is gone, is quiet", async () => {
    await expect(fund_delete("no-such-fund")).resolves.toBeUndefined();
  });
});
