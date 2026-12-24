import { expect, test } from "vitest";
import { create_test_db } from "../test-utils/pglite";

// 0117 and 0118 add the U.S. fiscal sponsorship paths' columns to registrations.
test("0117 and 0118 add nullable columns and leaves an existing registration as it was", async () => {
  const pre = await create_test_db({ stop_before: "0117" });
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
    const expected = [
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
      "o_payout_holder_type",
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
      "fsa_review_requested_at",
      "fsa_released_at",
      "fsa_alerted_at",
    ];
    expect(expected.filter((k) => !added.includes(k))).toEqual([]);
    expect(
      Object.fromEntries(Object.keys(before).map((k) => [k, after[k]]))
    ).toEqual(before);
    expect(Object.fromEntries(expected.map((k) => [k, after[k]]))).toEqual(
      Object.fromEntries(expected.map((k) => [k, null]))
    );

    const cols = await pre.client.query<{
      column_name: string;
      data_type: string;
      is_nullable: string;
      column_default: string | null;
    }>(
      `select column_name, data_type, is_nullable, column_default
       from information_schema.columns
       where table_name = 'registrations' and column_name = any($1)`,
      [expected]
    );
    expect(cols.rows).toHaveLength(expected.length);
    for (const c of cols.rows) {
      expect(c, c.column_name).toMatchObject({
        is_nullable: "YES",
        column_default: null,
      });
    }
    // The fiscal sponsorship columns hold document ids and free-form answers as
    // text, structured individuals as jsonb, the budget total as integer, and
    // the review's marks as timestamps.
    const expected_types: Record<string, string> = {
      o_fsa_template_eid: "text",
      o_incorporation_state: "text",
      o_articles_of_incorporation: "text",
      o_good_standing_cert: "text",
      o_ein_letter: "text",
      o_responsible_individuals: "jsonb",
      o_budget_doc: "text",
      o_budget_amount: "integer",
      o_budget_costs: "text",
      o_payout_holder_name: "text",
      o_payout_holder_type: "text",
      o_w9_weld_eid: "text",
      o_w9_doc_eid: "text",
      o_legal_name: "text",
      o_jurisdiction: "text",
      o_project_name: "text",
      o_project_purpose: "text",
      o_project_activities: "text",
      o_project_locations: "text",
      o_project_budget_summary: "text",
      o_project_individuals: "text",
      o_results_publication: "text",
      fsa_review_requested_at: "timestamp with time zone",
      fsa_released_at: "timestamp with time zone",
      fsa_alerted_at: "timestamp with time zone",
    };
    for (const [column_name, data_type] of Object.entries(expected_types)) {
      expect(
        cols.rows.find((c) => c.column_name === column_name),
        column_name
      ).toMatchObject({ data_type });
    }

    const indexes = await pre.client.query(
      `select 1 from pg_indexes
       where tablename = 'registrations'
         and indexname = 'registrations_o_w9_doc_eid_idx'`
    );
    expect(indexes.rows).toHaveLength(1);
  } finally {
    await pre.client.close();
  }
}, 30_000);
