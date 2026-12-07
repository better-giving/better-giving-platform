import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { seed_npo, seed_user } from "#/__tests__/fixtures/funds";
import { mint_site_client } from "../hosting/oauth-client";
import type { DbOrTx } from "../pg/queries/helpers";
import { user } from "../pg/schema/auth";
import { npos } from "../pg/schema/npo";
import { oauthClient } from "../pg/schema/oauth";
import {
  partner_events,
  partner_keys,
  partner_tenants,
} from "../pg/schema/partner";
import { create_test_db, type TestDb } from "../pg/test-utils/pglite";
import {
  event_host_set,
  event_secret_get,
  find_live_key,
  list_keys,
  mint_key,
  revoke_key,
  rotate_key,
} from "./keys";

// pglite's drizzle handle differs from neon's only in the result-type HKT
const as_db = (x: unknown) => x as DbOrTx;

const sha256_hex = (value: string) =>
  createHash("sha256").update(value).digest("hex");

let t: TestDb;

beforeAll(async () => {
  t = await create_test_db();
}, 30_000);

afterAll(async () => {
  await t?.client.close();
});

beforeEach(async () => {
  await t.db.delete(oauthClient);
  await t.db.delete(partner_events);
  await t.db.delete(partner_keys);
  await t.db.delete(partner_tenants);
  await t.db.delete(npos);
  await t.db.delete(user);
});

const seed_pair = async () => {
  const npo = (await seed_npo(t.db, {
    name: "Red Bird",
    registration_number: "EIN-RB",
  }))!;
  const staff = (await seed_user(t.db, "ada@test.com", "Ada", "Lovelace"))!;
  return { npo, staff };
};

/** every string in every partner row, to search for a leaked secret */
const stored_strings = async () => {
  const rows = [
    ...(await t.db.select().from(partner_keys)),
    ...(await t.db.select().from(partner_tenants)),
  ];
  return rows.flatMap((r) =>
    Object.values(r).filter((x): x is string => typeof x === "string")
  );
};

describe("mint_key", () => {
  test("returns an spk_ key once and stores only its hash, prefix and last4", async () => {
    const { npo, staff } = await seed_pair();

    const minted = await mint_key(as_db(t.db), {
      npo_id: npo.id,
      minted_by: staff.id,
    });

    expect(minted.key).toMatch(/^spk_[A-Za-z0-9_-]{43}$/);
    const [row] = await t.db
      .select()
      .from(partner_keys)
      .where(eq(partner_keys.id, minted.id));
    expect(row).toMatchObject({
      npo_id: npo.id,
      key_hash: sha256_hex(minted.key),
      prefix: minted.key.slice(0, 8),
      last4: minted.key.slice(-4),
      minted_by: staff.id,
      revoked_at: null,
    });
    for (const s of await stored_strings()) {
      expect(s).not.toContain(minted.key);
    }
  });

  test("the first mint creates the tenant with its event secret sealed, and returns that secret once", async () => {
    const { npo, staff } = await seed_pair();

    const first = await mint_key(as_db(t.db), {
      npo_id: npo.id,
      minted_by: staff.id,
    });
    const second = await mint_key(as_db(t.db), {
      npo_id: npo.id,
      minted_by: staff.id,
    });

    expect(first.event_secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    expect(second.event_secret).toBeNull();
    const tenants = await t.db.select().from(partner_tenants);
    expect(tenants).toHaveLength(1);
    expect(tenants[0]!.npo_id).toBe(npo.id);
    const raw = first.event_secret!;
    for (const s of await stored_strings()) {
      expect(s).not.toContain(raw);
      expect(s).not.toContain(raw.slice("whsec_".length));
    }
    expect(await event_secret_get(as_db(t.db), npo.id)).toBe(raw);
  });

  test("event_secret_get is null for a nonprofit with no tenant", async () => {
    const { npo } = await seed_pair();
    expect(await event_secret_get(as_db(t.db), npo.id)).toBeNull();
  });
});

describe("find_live_key", () => {
  test("finds a minted key's id and nonprofit, and nothing for an unknown or malformed token", async () => {
    const { npo, staff } = await seed_pair();
    const minted = await mint_key(as_db(t.db), {
      npo_id: npo.id,
      minted_by: staff.id,
    });

    expect(await find_live_key(as_db(t.db), minted.key)).toEqual({
      id: minted.id,
      npo_id: npo.id,
    });
    const unknown = `spk_${"A".repeat(43)}`;
    expect(await find_live_key(as_db(t.db), unknown)).toBeNull();
    expect(await find_live_key(as_db(t.db), `${minted.key}x`)).toBeNull();
    expect(
      await find_live_key(as_db(t.db), minted.key.replace("spk_", "bgc_"))
    ).toBeNull();
  });

  test("touches last_used_at on the database clock, at most once a minute", async () => {
    const { npo, staff } = await seed_pair();

    // now() is fixed for a transaction, so each stamp is checked against it
    const ages = await t.db.transaction(async (tx) => {
      const minted = await mint_key(as_db(tx), {
        npo_id: npo.id,
        minted_by: staff.id,
      });
      const used_age = async () => {
        const [row] = await tx
          .select({
            age: sql<string>`extract(epoch from now() - ${partner_keys.last_used_at})`,
          })
          .from(partner_keys);
        return Number(row!.age);
      };
      const used_ago = (seconds: number) =>
        tx.update(partner_keys).set({
          last_used_at: sql`now() - make_interval(secs => ${seconds})`,
        });

      await new Promise((r) => setTimeout(r, 5));
      await find_live_key(as_db(tx), minted.key);
      const first = await used_age();
      await used_ago(59);
      await find_live_key(as_db(tx), minted.key);
      const fresh = await used_age();
      await used_ago(61);
      await find_live_key(as_db(tx), minted.key);
      return { first, fresh, stale: await used_age() };
    });

    expect(ages).toEqual({ first: 0, fresh: 59, stale: 0 });
  });

  test("a revoked key is not live, and revoke needs the key's own nonprofit", async () => {
    const { npo, staff } = await seed_pair();
    const other = (await seed_npo(t.db, { registration_number: "EIN-OT" }))!;
    const minted = await mint_key(as_db(t.db), {
      npo_id: npo.id,
      minted_by: staff.id,
    });

    expect(
      await revoke_key(as_db(t.db), {
        id: minted.id,
        npo_id: other.id,
        revoked_by: staff.id,
      })
    ).toBe(false);
    expect(await find_live_key(as_db(t.db), minted.key)).not.toBeNull();

    expect(
      await revoke_key(as_db(t.db), {
        id: minted.id,
        npo_id: npo.id,
        revoked_by: staff.id,
      })
    ).toBe(true);
    expect(await find_live_key(as_db(t.db), minted.key)).toBeNull();
    const [row] = await t.db.select().from(partner_keys);
    expect(row!.revoked_by).toBe(staff.id);
    expect(
      await revoke_key(as_db(t.db), {
        id: minted.id,
        npo_id: npo.id,
        revoked_by: staff.id,
      })
    ).toBe(false);
  });

  test("stamps revoked_at from the database clock, as created_at is", async () => {
    const { npo, staff } = await seed_pair();

    // now() is fixed for a transaction, so only a db-clock stamp can match
    const id = await t.db.transaction(async (tx) => {
      const minted = await mint_key(as_db(tx), {
        npo_id: npo.id,
        minted_by: staff.id,
      });
      await new Promise((r) => setTimeout(r, 5));
      await revoke_key(as_db(tx), {
        id: minted.id,
        npo_id: npo.id,
        revoked_by: staff.id,
      });
      return minted.id;
    });

    const [row] = await t.db
      .select()
      .from(partner_keys)
      .where(eq(partner_keys.id, id));
    expect(row!.revoked_at).toBe(row!.created_at);
  });
});

describe("rotate_key", () => {
  test("revokes every live key of the nonprofit and returns a new working key, no event secret", async () => {
    const { npo, staff } = await seed_pair();
    const other = (await seed_npo(t.db, { registration_number: "EIN-OT" }))!;
    const a = await mint_key(as_db(t.db), {
      npo_id: npo.id,
      minted_by: staff.id,
    });
    const b = await mint_key(as_db(t.db), {
      npo_id: npo.id,
      minted_by: staff.id,
    });
    const theirs = await mint_key(as_db(t.db), {
      npo_id: other.id,
      minted_by: staff.id,
    });
    const secret = await event_secret_get(as_db(t.db), npo.id);

    const rotated = await rotate_key(as_db(t.db), {
      npo_id: npo.id,
      rotated_by: staff.id,
    });

    expect(rotated).toMatchObject({ revoked: 2 });
    expect(rotated).not.toHaveProperty("event_secret");
    expect(await find_live_key(as_db(t.db), a.key)).toBeNull();
    expect(await find_live_key(as_db(t.db), b.key)).toBeNull();
    expect(await find_live_key(as_db(t.db), rotated!.key)).toEqual({
      id: rotated!.id,
      npo_id: npo.id,
    });
    expect(await find_live_key(as_db(t.db), theirs.key)).not.toBeNull();
    expect(await event_secret_get(as_db(t.db), npo.id)).toBe(secret);
  });

  test("revokes on the database clock, at the instant its replacement is created", async () => {
    const { npo, staff } = await seed_pair();
    const old = await mint_key(as_db(t.db), {
      npo_id: npo.id,
      minted_by: staff.id,
    });

    // now() is fixed at the outer transaction's start; the wall clock moves on
    const rotated = await t.db.transaction(async (tx) => {
      await tx.execute(sql`select now()`);
      await new Promise((r) => setTimeout(r, 5));
      return rotate_key(as_db(tx), { npo_id: npo.id, rotated_by: staff.id });
    });

    const row = async (id: string) => {
      const [r] = await t.db
        .select()
        .from(partner_keys)
        .where(eq(partner_keys.id, id));
      return r!;
    };
    expect((await row(old.id)).revoked_at).toBe(
      (await row(rotated!.id)).created_at
    );
  });

  test("is null for a nonprofit that never minted, and creates nothing", async () => {
    const { npo, staff } = await seed_pair();

    expect(
      await rotate_key(as_db(t.db), { npo_id: npo.id, rotated_by: staff.id })
    ).toBeNull();
    expect(await t.db.select().from(partner_keys)).toHaveLength(0);
    expect(await t.db.select().from(partner_tenants)).toHaveLength(0);
  });
});

describe("list_keys", () => {
  test("lists the nonprofit's keys, live and revoked, newest first, with no hash", async () => {
    const { npo, staff } = await seed_pair();
    const other = (await seed_npo(t.db, { registration_number: "EIN-OT" }))!;
    const a = await mint_key(as_db(t.db), {
      npo_id: npo.id,
      minted_by: staff.id,
    });
    await rotate_key(as_db(t.db), { npo_id: npo.id, rotated_by: staff.id });
    await mint_key(as_db(t.db), { npo_id: other.id, minted_by: staff.id });

    const listed = await list_keys(as_db(t.db), npo.id);

    expect(listed).toHaveLength(2);
    expect(Object.keys(listed[0]!).sort()).toEqual([
      "created_at",
      "id",
      "last4",
      "last_used_at",
      "prefix",
      "revoked_at",
    ]);
    expect(listed[1]).toMatchObject({ id: a.id, prefix: a.prefix });
    expect(listed[1]!.revoked_at).not.toBeNull();
    expect(listed[0]!.revoked_at).toBeNull();
  });
});

describe("event_host_set", () => {
  test("sets and clears the site host, and is false for a nonprofit with no tenant", async () => {
    const { npo, staff } = await seed_pair();
    expect(
      await event_host_set(as_db(t.db), npo.id, "giving.example.org")
    ).toBe(false);
    await mint_key(as_db(t.db), { npo_id: npo.id, minted_by: staff.id });

    expect(
      await event_host_set(as_db(t.db), npo.id, "giving.example.org")
    ).toBe(true);
    const host = async () =>
      (
        await t.db
          .select({ h: partner_tenants.event_host })
          .from(partner_tenants)
          .where(eq(partner_tenants.npo_id, npo.id))
      )[0].h;
    expect(await host()).toBe("giving.example.org");
    expect(await event_host_set(as_db(t.db), npo.id, null)).toBe(true);
    expect(await host()).toBeNull();
  });
});

describe("a hosted site's sign-in client", () => {
  const client_for = async (key_id: string) => {
    await mint_site_client(as_db(t.db), {
      key_id,
      label: "hope-water",
      name: "Hope Water",
    });
    return t.db.select().from(oauthClient);
  };

  test("goes when its key is revoked, and only then", async () => {
    const { npo, staff } = await seed_pair();
    const a = await mint_key(as_db(t.db), {
      npo_id: npo.id,
      minted_by: staff.id,
    });
    const b = await mint_key(as_db(t.db), {
      npo_id: npo.id,
      minted_by: staff.id,
    });
    await client_for(a.id);
    await client_for(b.id);

    await revoke_key(as_db(t.db), {
      id: a.id,
      npo_id: npo.id,
      revoked_by: staff.id,
    });

    const left = await t.db.select().from(oauthClient);
    expect(left.map((c) => c.referenceId)).toEqual([b.id]);
  });

  test("goes when its key is rotated away", async () => {
    const { npo, staff } = await seed_pair();
    const a = await mint_key(as_db(t.db), {
      npo_id: npo.id,
      minted_by: staff.id,
    });
    await client_for(a.id);

    await rotate_key(as_db(t.db), { npo_id: npo.id, rotated_by: staff.id });

    expect(await t.db.select().from(oauthClient)).toHaveLength(0);
  });
});

describe("a sign-in client only goes with its own key", () => {
  test("a revoke that matches nothing removes no client", async () => {
    const { npo, staff } = await seed_pair();
    const other = (await seed_npo(t.db, { registration_number: "EIN-OT2" }))!;
    const mine = await mint_key(as_db(t.db), {
      npo_id: npo.id,
      minted_by: staff.id,
    });
    await mint_site_client(as_db(t.db), {
      key_id: mine.id,
      label: "hope-water",
      name: "H",
    });

    // another nonprofit's id, then an already revoked key
    expect(
      await revoke_key(as_db(t.db), {
        id: mine.id,
        npo_id: other.id,
        revoked_by: null,
      })
    ).toBe(false);
    expect(await t.db.select().from(oauthClient)).toHaveLength(1);
    await revoke_key(as_db(t.db), {
      id: mine.id,
      npo_id: npo.id,
      revoked_by: null,
    });
    expect(await t.db.select().from(oauthClient)).toHaveLength(0);
  });

  test("a rotation touches only that nonprofit's clients", async () => {
    const { npo, staff } = await seed_pair();
    const other = (await seed_npo(t.db, { registration_number: "EIN-OT3" }))!;
    const mine = await mint_key(as_db(t.db), {
      npo_id: npo.id,
      minted_by: staff.id,
    });
    const theirs = await mint_key(as_db(t.db), {
      npo_id: other.id,
      minted_by: staff.id,
    });
    await mint_site_client(as_db(t.db), {
      key_id: mine.id,
      label: "hope-water",
      name: "H",
    });
    await mint_site_client(as_db(t.db), {
      key_id: theirs.id,
      label: "other-site",
      name: "O",
    });

    await rotate_key(as_db(t.db), { npo_id: npo.id, rotated_by: staff.id });

    const left = await t.db.select().from(oauthClient);
    expect(left.map((c) => c.referenceId)).toEqual([theirs.id]);
  });
});
