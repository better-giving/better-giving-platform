import { afterAll, beforeAll, expect, test } from "vitest";
import {
  create_test_db,
  seed_npo_sql,
  type TestDb,
} from "../test-utils/pglite";

// 0115 ends the staff review of wallet hosts: a host still waiting is allowed
// and due for the writer, and a refused one is no longer the nonprofit's
let t: TestDb;

beforeAll(async () => {
  t = await create_test_db({ stop_before: "0115" });
}, 30_000);

afterAll(async () => {
  await t?.client.close();
});

test("a waiting host is allowed and due, a refused one is dropped, and others keep their state", async () => {
  const npo = await seed_npo_sql(t.client, "EIN-0115");
  await t.client.exec(`
    insert into partner_wallet_hosts (host, next_attempt_at) values
      ('waiting.example.org', null),
      ('held.example.org', now() + interval '1 hour'),
      ('refused.example.org', null),
      ('approved.example.org', null);
    insert into partner_wallet_host_npos (host, npo_id, review) values
      ('waiting.example.org', ${npo}, 'waiting'),
      ('held.example.org', ${npo}, 'waiting'),
      ('refused.example.org', ${npo}, 'refused'),
      ('approved.example.org', ${npo}, 'approved');
  `);

  await t.migrate_rest();

  const links = await t.client.query<{ host: string; review: string }>(
    "select host, review from partner_wallet_host_npos order by host"
  );
  expect(links.rows).toEqual([
    { host: "approved.example.org", review: "approved" },
    { host: "held.example.org", review: "auto" },
    { host: "waiting.example.org", review: "auto" },
  ]);

  const due = await t.client.query<{ host: string; due: boolean }>(
    "select host, next_attempt_at <= now() as due from partner_wallet_hosts where next_attempt_at is not null order by host"
  );
  // a backoff already set is left for the writer to honor
  expect(due.rows).toEqual([
    { host: "held.example.org", due: false },
    { host: "waiting.example.org", due: true },
  ]);

  // a link written without a review value, as the code now writes one
  const other = await seed_npo_sql(t.client, "EIN-0115-B");
  const added = await t.client.query<{ review: string }>(
    `insert into partner_wallet_host_npos (host, npo_id) values ('approved.example.org', ${other}) returning review`
  );
  expect(added.rows).toEqual([{ review: "auto" }]);
});
