import { asc, eq } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import type { DbOrTx } from "../queries/helpers";
import { npo_update } from "../queries/npo";
import {
  create_test_db,
  seed_npo_sql,
  type TestDb,
} from "../test-utils/pglite";
import { npo_status_audit, npos } from "./npo";

const as_db = (x: unknown) => x as DbOrTx;

describe("0109 npo_status_audit trigger", () => {
  let t: TestDb;

  beforeAll(async () => {
    t = await create_test_db();
  }, 30_000);

  afterAll(async () => {
    await t?.client.close();
  });

  beforeEach(async () => {
    await t.db.delete(npo_status_audit);
    await t.db.delete(npos);
  });

  async function audit_rows(npo_id: number) {
    return t.db
      .select()
      .from(npo_status_audit)
      .where(eq(npo_status_audit.npo_id, npo_id))
      .orderBy(asc(npo_status_audit.id));
  }

  test("records initial active and published values on direct SQL insert", async () => {
    const id = await seed_npo_sql(t.client, "EIN-0109-INS");
    const rows = await audit_rows(id);

    expect(rows).toHaveLength(2);
    expect(
      rows.map((r) => ({ field: r.field, old: r.old_value, next: r.new_value }))
    ).toEqual([
      { field: "active", old: null, next: true },
      { field: "published", old: null, next: false },
    ]);
    for (const r of rows) {
      expect(r.db_user.length).toBeGreaterThan(0);
      expect(r.actor).toBeNull();
      expect(r.source.length).toBeGreaterThan(0);
      expect(Date.parse(r.changed_at)).not.toBeNaN();
    }
  });

  test("records manual SQL switch-off of active with db_user and application_name source", async () => {
    const id = await seed_npo_sql(t.client, "EIN-0109-SQL");
    await t.db.delete(npo_status_audit);

    await t.client.query(`set application_name = 'manual-psql-session'`);
    try {
      await t.client.query(`update npos set active = false where id = $1`, [
        id,
      ]);
    } finally {
      await t.client.query(`reset application_name`);
    }

    const rows = await audit_rows(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      npo_id: id,
      field: "active",
      old_value: true,
      new_value: false,
      actor: null,
      source: "manual-psql-session",
    });
    expect(rows[0]!.db_user.length).toBeGreaterThan(0);
  });

  test("records both fields when active and published change in one update", async () => {
    const id = await seed_npo_sql(t.client, "EIN-0109-BOTH");
    await t.db.delete(npo_status_audit);

    await t.client.query(
      `update npos set active = false, published = true where id = $1`,
      [id]
    );

    const rows = await audit_rows(id);
    expect(
      rows.map((r) => ({
        field: r.field,
        old: r.old_value,
        next: r.new_value,
      }))
    ).toEqual([
      { field: "active", old: true, next: false },
      { field: "published", old: false, next: true },
    ]);
  });

  test("skips no-op status writes and updates to unrelated columns", async () => {
    const id = await seed_npo_sql(t.client, "EIN-0109-NOOP");
    await t.db.delete(npo_status_audit);

    await t.client.query(
      `update npos set cash = 250, tagline = 'still here' where id = $1`,
      [id]
    );
    await t.client.query(
      `update npos set active = true, published = false where id = $1`,
      [id]
    );

    expect(await audit_rows(id)).toEqual([]);
  });

  test("captures transaction-local app actor and source on npo_update without leaking to later queries", async () => {
    const id = await seed_npo_sql(t.client, "EIN-0109-APP");
    await t.db.delete(npo_status_audit);

    await npo_update(
      as_db(t.db),
      id,
      { published: true },
      { actor: "admin@better.giving", source: "admin:endow-update" }
    );
    await t.client.query(`update npos set active = false where id = $1`, [id]);

    const rows = await audit_rows(id);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      field: "published",
      old_value: false,
      new_value: true,
      actor: "admin@better.giving",
      source: "admin:endow-update",
    });
    expect(rows[1]).toMatchObject({
      field: "active",
      old_value: true,
      new_value: false,
      actor: null,
    });
    expect(rows[1]!.source).not.toBe("admin:endow-update");
  });

  test("falls back to unknown when both app.source and application_name are empty", async () => {
    const id = await seed_npo_sql(t.client, "EIN-0109-UNK");
    await t.db.delete(npo_status_audit);

    await t.client.query(`set application_name = ''`);
    try {
      await t.client.query(`update npos set active = false where id = $1`, [
        id,
      ]);
    } finally {
      await t.client.query(`reset application_name`);
    }

    const rows = await audit_rows(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      npo_id: id,
      field: "active",
      old_value: true,
      new_value: false,
      actor: null,
      source: "unknown",
    });
  });

  test("handles npo_update inside an outer transaction and rolls back audit rows on abort", async () => {
    const id = await seed_npo_sql(t.client, "EIN-0109-TX");
    await t.db.delete(npo_status_audit);

    await expect(
      t.db.transaction(async (tx) => {
        await npo_update(
          as_db(tx),
          id,
          { published: true },
          { actor: "staff@better.giving", source: "admin:endow-update" }
        );
        throw new Error("abort outer tx");
      })
    ).rejects.toThrow("abort outer tx");
    expect(await audit_rows(id)).toEqual([]);

    await t.db.transaction(async (tx) => {
      await npo_update(
        as_db(tx),
        id,
        { published: true },
        { actor: "staff@better.giving", source: "admin:endow-update" }
      );
      // a later untagged status write in the same outer tx must not inherit
      // the inner npo_update's actor or source
      await tx.update(npos).set({ active: false }).where(eq(npos.id, id));
    });
    const rows = await audit_rows(id);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      npo_id: id,
      field: "published",
      old_value: false,
      new_value: true,
      actor: "staff@better.giving",
      source: "admin:endow-update",
    });
    expect(rows[1]).toMatchObject({
      npo_id: id,
      field: "active",
      old_value: true,
      new_value: false,
      actor: null,
    });
    expect(rows[1]!.source).not.toBe("admin:endow-update");
  });

  test("leaves no audit rows or leaked settings when npo_update rejects", async () => {
    const [npo] = await t.db
      .insert(npos)
      .values({
        registration_number: "EIN-0109-FAIL",
        name: "Kept Slug NPO",
        endow_designation: "Charity",
        overview_pt: "[]",
        hq_country: "United States",
        slug: "kept-slug",
      })
      .returning();
    await t.db.delete(npo_status_audit);

    await expect(
      npo_update(
        as_db(t.db),
        npo!.id,
        { slug: "other-slug", published: true },
        { actor: "staff@better.giving", source: "admin:endow-update" }
      )
    ).rejects.toThrow();

    expect(await audit_rows(npo!.id)).toEqual([]);

    await t.client.query(`update npos set active = false where id = $1`, [
      npo!.id,
    ]);
    const rows = await audit_rows(npo!.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      field: "active",
      old_value: true,
      new_value: false,
      actor: null,
    });
    expect(rows[0]!.source).not.toBe("admin:endow-update");
  });

  test("preserves audit rows if the nonprofit row is later deleted", async () => {
    const id = await seed_npo_sql(t.client, "EIN-0109-DEL");
    await t.client.query(`update npos set active = false where id = $1`, [id]);
    await t.db.delete(npos).where(eq(npos.id, id));

    const rows = await audit_rows(id);
    expect(rows).toHaveLength(3);
    expect(rows[2]).toMatchObject({
      npo_id: id,
      field: "active",
      old_value: true,
      new_value: false,
    });
  });

  test("rejects field names outside active and published", async () => {
    const id = await seed_npo_sql(t.client, "EIN-0109-CHK");
    await expect(
      t.client.query(
        `insert into npo_status_audit (npo_id, field, old_value, new_value, db_user, source)
         values ($1, 'cash', false, true, 'tester', 'sql')`,
        [id]
      )
    ).rejects.toMatchObject({
      constraint: "npo_status_audit_field_check",
    });
  });
});

test("0109 applies cleanly on top of pre-existing npos rows", async () => {
  const pre = await create_test_db({ stop_before: "0109" });
  try {
    const id = await seed_npo_sql(pre.client, "EIN-0109-PRE");
    await pre.migrate_rest();

    await pre.client.query(`update npos set active = false where id = $1`, [
      id,
    ]);
    const rows = await pre.db
      .select()
      .from(npo_status_audit)
      .where(eq(npo_status_audit.npo_id, id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      npo_id: id,
      field: "active",
      old_value: true,
      new_value: false,
    });
  } finally {
    await pre.client.close();
  }
});
