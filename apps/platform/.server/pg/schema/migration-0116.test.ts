import { expect, test } from "vitest";
import { create_test_db } from "../test-utils/pglite";

// 0116 only adds nullable columns with no default: a registration written
// before it keeps every value and reads null in each new column. a null
// o_fsa_template_eid is what keeps that row on the 2024 agreement.
test("0116 adds nullable columns and leaves an existing registration as it was", async () => {
  const pre = await create_test_db({ stop_before: "0116" });
  try {
    await pre.client.query(
      `insert into registrations (id, r_id, status, o_type, o_fsa_doc_eid, updated_at)
       values ('r-legacy', 'jane@test.com', '01', 'other', 'doc-0', '2026-09-01T00:00:00.000Z')`
    );
    const read = async () =>
      (
        await pre.client.query<Record<string, unknown>>(
          `select * from registrations where id = 'r-legacy'`
        )
      ).rows[0]!;
    const before = await read();

    await pre.migrate_rest();

    const after = await read();
    const added = Object.keys(after).filter((k) => !(k in before));
    expect(added.sort()).toEqual(
      [
        "o_fsa_template_eid",
        "o_incorporation_state",
        "o_articles_of_incorporation",
        "o_good_standing_cert",
        "o_ein_letter",
        "o_responsible_individuals",
        "o_budget_doc",
        "o_budget_amount",
        "o_budget_costs",
        "o_payout_holder_name",
        "o_w9_weld_eid",
        "o_w9_doc_eid",
        "o_legal_name",
        "o_jurisdiction",
        "o_project_name",
        "o_project_purpose",
        "o_project_activities",
        "o_project_locations",
        "o_project_budget_summary",
        "o_project_individuals",
        "o_results_publication",
      ].sort()
    );
    expect(after).toEqual({
      ...before,
      ...Object.fromEntries(added.map((k) => [k, null])),
    });

    const cols = await pre.client.query<{
      column_name: string;
      is_nullable: string;
      column_default: string | null;
    }>(
      `select column_name, is_nullable, column_default
       from information_schema.columns
       where table_name = 'registrations' and column_name = any($1)`,
      [added]
    );
    expect(cols.rows).toHaveLength(added.length);
    for (const c of cols.rows) {
      expect(c, c.column_name).toMatchObject({
        is_nullable: "YES",
        column_default: null,
      });
    }
  } finally {
    await pre.client.close();
  }
});
