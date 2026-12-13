import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import type { DbOrTx } from "../pg/queries/helpers";
import { create_test_db, seed_npo_sql } from "../pg/test-utils/pglite";
import type { Transport } from "./webhook-send";

vi.mock("#/errors/report", () => ({ report_error: vi.fn() }));

const { sweep_events } = await import("./deliver");
const { seal } = await import("./keys");
const { valid_host } = await import("./webhook-send");

// the migration that adds partner webhook endpoints, applied over rows written
// under the schema before it
let t: Awaited<ReturnType<typeof create_test_db>>;
let with_host: number;
let without_host: number;
// hosts `valid_host` refuses: the migration carries them `disabled`
const BAD_HOSTS = [
  "Giving.Example.org",
  "10.0.0.1",
  "localhost",
  "db.internal",
  "nodots",
  "printer.local",
  "box.lan",
  "nas.home",
  "files.corp",
  "ad.localdomain",
  "host.example.org:8443",
  "evil.example.org/path",
  "example.org.",
  `${"a".repeat(64)}.example.org`,
  `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(63)}.org`,
];
// hosts it passes: the same rule as `valid_host`
const GOOD_HOSTS = [
  "giving.example.org",
  "giving.example.co.uk",
  "a-b.example.org",
  `${"a".repeat(63)}.example.org`,
];
const bad_tenants: Record<string, number> = {};
const good_tenants: Record<string, number> = {};

type Row = Record<string, unknown>;
const q = async (sql: string): Promise<Row[]> =>
  (await t.client.query<Row>(sql)).rows;

beforeAll(async () => {
  t = await create_test_db({ stop_before: "0096" });
  with_host = await seed_npo_sql(t.client, "EIN-MIG-HOST");
  without_host = await seed_npo_sql(t.client, "EIN-MIG-NOHOST");
  for (const [i, host] of BAD_HOSTS.entries()) {
    const npo = await seed_npo_sql(t.client, `EIN-MIG-BAD${i}`);
    bad_tenants[host] = npo;
    await t.client.exec(`
      insert into partner_tenants (npo_id, event_secret, event_host) values (${npo}, 'sealed-secret-bad-${i}', '${host}');
      insert into partner_events (id, npo_id, seq, type, dedupe_key, data, created_at, next_attempt_at) values
        ('evt_bad_${i}', ${npo}, 1, 'payment.settled', 'kb${i}', '{}', now() - interval '1 hour', now() - interval '1 minute');
    `);
  }
  for (const [i, host] of GOOD_HOSTS.entries()) {
    const npo = await seed_npo_sql(t.client, `EIN-MIG-GOOD${i}`);
    good_tenants[host] = npo;
    await t.client.exec(
      `insert into partner_tenants (npo_id, event_secret, event_host) values (${npo}, 'sealed-secret-good-${i}', '${host}')`
    );
  }
  await t.client.exec(`
    insert into partner_tenants (npo_id, event_secret, event_host, created_at) values
      (${with_host}, 'sealed-secret-of-host', 'giving.example.org', now() - interval '30 days'),
      (${without_host}, 'sealed-secret-of-none', null, now());
    insert into partner_events (id, npo_id, seq, type, dedupe_key, data, created_at, delivered_at, attempts, last_status) values
      ('evt_delivered', ${with_host}, 1, 'payment.settled', 'k1', '{}', now() - interval '2 days', now() - interval '2 days', 1, 204);
    insert into partner_events (id, npo_id, seq, type, dedupe_key, data, created_at, abandoned_at, attempts, last_status) values
      ('evt_abandoned', ${with_host}, 2, 'payment.failed', 'k2', '{}', now() - interval '5 days', now() - interval '2 days', 12, 500);
    insert into partner_events (id, npo_id, seq, type, dedupe_key, data, created_at, next_attempt_at, attempts, last_status) values
      ('evt_retrying', ${with_host}, 3, 'payout.settled', 'k3', '{}', now() - interval '1 hour', now() + interval '5 minutes', 2, 503);
    insert into partner_events (id, npo_id, seq, type, dedupe_key, data, created_at, delivered_at) values
      ('evt_aged', ${with_host}, 4, 'payment.settled', 'k4', '{}', now() - interval '100 days', now() - interval '100 days');
    insert into partner_events (id, npo_id, seq, type, dedupe_key, data, created_at) values
      ('evt_nohost', ${without_host}, 1, 'payment.settled', 'k5', '{}', now() - interval '1 hour');
  `);
  await t.migrate_rest();
}, 60_000);

afterAll(async () => {
  await t?.client.close();
});

describe("0096_partner_webhook_endpoints carry-over", () => {
  test("a tenant with a host gets one enabled endpoint: its url, all 13 types, its own sealed secret, no creator", async () => {
    const rows = await q(
      `select * from partner_webhook_endpoints where npo_id = ${with_host}`
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      url: "https://giving.example.org/api/sponsor/events",
      state: "enabled",
      secret_sealed: "sealed-secret-of-host",
      created_by: null,
      previous_secret_sealed: null,
      consecutive_failures: 0,
    });
    // the migration's own list, frozen: a later event type is not its concern
    expect([...(rows[0].event_types as string[])].sort()).toEqual([
      "availability.changed",
      "payment.dispute_closed",
      "payment.disputed",
      "payment.expired",
      "payment.failed",
      "payment.refund_failed",
      "payment.refunded",
      "payment.settled",
      "payout.returned",
      "payout.settled",
      "recurring.charged",
      "recurring.ended",
      "recurring.failed",
    ]);
  });

  test("a tenant without a host gets nothing, and the old columns are left in place", async () => {
    expect(
      await q(
        `select 1 from partner_webhook_endpoints where npo_id = ${without_host}`
      )
    ).toEqual([]);
    const tenants = await q(
      `select npo_id, event_host, event_secret from partner_tenants where npo_id in (${with_host}, ${without_host}) order by npo_id`
    );
    expect(tenants).toEqual([
      {
        npo_id: with_host,
        event_host: "giving.example.org",
        event_secret: "sealed-secret-of-host",
      },
      {
        npo_id: without_host,
        event_host: null,
        event_secret: "sealed-secret-of-none",
      },
    ]);
  });

  test("the events still kept keep their push state: delivered stays delivered, a retry in flight carries on", async () => {
    const rows = await q(
      `select event_id, result, attempts, last_status, next_attempt_at is not null as due from partner_webhook_deliveries where event_id not like 'evt_bad_%' order by event_id`
    );
    expect(rows).toEqual([
      {
        event_id: "evt_abandoned",
        result: "abandoned",
        attempts: 12,
        last_status: 500,
        due: false,
      },
      {
        event_id: "evt_delivered",
        result: "delivered",
        attempts: 1,
        last_status: 204,
        due: false,
      },
      {
        event_id: "evt_retrying",
        result: "retrying",
        attempts: 2,
        last_status: 503,
        due: true,
      },
    ]);
  });

  test("an event past the 90 days kept, and one of a tenant without a host, are given no delivery", async () => {
    const ids = (
      await q("select event_id from partner_webhook_deliveries")
    ).map((r) => r.event_id);
    expect(ids).not.toContain("evt_aged");
    expect(ids).not.toContain("evt_nohost");
  });

  test("a carried endpoint dates from its tenant", async () => {
    const rows = await q(
      `select e.created_at = t.created_at as same, e.created_at < now() - interval '29 days' as old from partner_webhook_endpoints e join partner_tenants t using (npo_id) where e.npo_id = ${with_host}`
    );
    expect(rows).toEqual([{ same: true, old: true }]);
  });

  test("the lists here are what `valid_host` says, so the SQL rule and the TS rule cannot drift apart", () => {
    for (const host of BAD_HOSTS) expect(valid_host(host), host).toBe(false);
    for (const host of GOOD_HOSTS) expect(valid_host(host), host).toBe(true);
  });

  test("every host `valid_host` accepts is carried enabled", async () => {
    for (const host of GOOD_HOSTS) {
      const rows = await q(
        `select state from partner_webhook_endpoints where npo_id = ${good_tenants[host]}`
      );
      expect(rows, host).toEqual([{ state: "enabled" }]);
    }
  });

  test("a host `valid_host` refuses is carried disabled, with its url, all types and secret, and is never sent to", async () => {
    for (const [i, host] of BAD_HOSTS.entries()) {
      const rows = await q(
        `select url, state, secret_sealed, cardinality(event_types) as n from partner_webhook_endpoints where npo_id = ${bad_tenants[host]}`
      );
      expect(rows, host).toEqual([
        {
          url: `https://${host}/api/sponsor/events`,
          state: "disabled",
          secret_sealed: `sealed-secret-bad-${i}`,
          n: 13,
        },
      ]);
    }
    const transport: Transport = vi.fn(async () => ({
      status: 204,
      reason: null,
      excerpt: "",
    }));

    await sweep_events(t.db as unknown as DbOrTx, { transport });

    expect(transport).not.toHaveBeenCalled();
    const left = await q(
      "select result from partner_webhook_deliveries d join partner_webhook_endpoints w on w.id = d.endpoint_id where w.state = 'disabled'"
    );
    expect(left).toHaveLength(BAD_HOSTS.length);
    expect(left.every((r) => r.result === "retrying")).toBe(true);

    // and the retries were due: a url that can be reached, and enabled, is what lets one send
    await q(
      `update partner_webhook_endpoints set secret_sealed = '${seal("whsec_dGVzdA==")}', url = 'https://fixed.example.org/in', state = 'enabled' where npo_id = ${bad_tenants.nodots} returning id`
    );
    await sweep_events(t.db as unknown as DbOrTx, { transport });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  test("migration 0098 drops the dead push index and keys the log by when a delivery first entered it", async () => {
    const idx = await q(
      "select indexname, indexdef from pg_indexes where indexname in ('partner_events_due_idx', 'partner_webhook_deliveries_log_idx')"
    );
    expect(idx.map((r) => r.indexname)).toEqual([
      "partner_webhook_deliveries_log_idx",
    ]);
    expect(String(idx[0].indexdef)).toMatch(/occurred_at DESC.*id DESC/);
    // carried deliveries take their created_at as the time they entered the log
    const rows = await q(
      "select count(*)::int as n, count(*) filter (where occurred_at = created_at)::int as same from partner_webhook_deliveries"
    );
    expect(rows[0].n).toBeGreaterThan(0);
    expect(rows[0].same).toBe(rows[0].n);
  });

  test("migration 0099 indexes occurred_at alone, for the 90-day cleanup", async () => {
    const idx = await q(
      "select indexdef from pg_indexes where indexname = 'partner_webhook_deliveries_occurred_at_idx'"
    );
    expect(idx).toHaveLength(1);
    expect(String(idx[0].indexdef)).toMatch(
      /ON public\.partner_webhook_deliveries USING btree \(occurred_at\)$/
    );
  });

  test("the tables carry the cap's lookups: unique per endpoint and event, and gone with the endpoint", async () => {
    await expect(
      t.client
        .exec(`insert into partner_webhook_deliveries (endpoint_id, event_id, event_type, result)
        select endpoint_id, event_id, event_type, 'retrying' from partner_webhook_deliveries limit 1`)
    ).rejects.toThrow(/duplicate key/);
    await t.client.exec(
      `delete from partner_webhook_endpoints where npo_id = ${with_host}`
    );
    expect(
      await q(
        "select 1 from partner_webhook_deliveries where event_id not like 'evt_bad_%'"
      )
    ).toEqual([]);
  });
});
