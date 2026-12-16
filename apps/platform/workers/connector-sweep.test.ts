import { createHash } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { seed_npo, seed_user } from "#/__tests__/fixtures/funds";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const sent = vi.hoisted(() => [] as unknown[]);

vi.mock("$/pg/db", () => ({
  db: new Proxy({} as any, {
    get(_, prop) {
      return (test_db.current!.db as any)[prop];
    },
  }),
  with_db_scope: (_ctx: unknown, fn: () => Promise<void>) => fn(),
}));
vi.mock("$/cloudflare", () => ({
  worker_bindings: () => ({
    QUEUE: {
      send: async (body: unknown) => {
        sent.push(body);
      },
    },
    QUEUE_DLQ: { send: vi.fn() },
  }),
}));
vi.mock("#/routes/api.q-handler.$event/handlers", () => ({
  run_handler: vi.fn(),
  recover_npo: vi.fn(),
}));
vi.mock("#/errors/report", () => ({ report_error: vi.fn() }));

import { user } from "$/pg/schema/auth";
import {
  connector_codes,
  connector_idempotency,
  connector_keys,
  connector_photo_links,
} from "$/pg/schema/connector";
import { hosted_photo_links } from "$/pg/schema/hosted-sites";
import { npos } from "$/pg/schema/npo";
import { queue_dedupe } from "$/pg/schema/queue-dedupe";
import { create_test_db } from "$/pg/test-utils/pglite";
import { run_queue } from "./queue";
import { run_scheduled } from "./scheduled";

const db = () => test_db.current!.db;
const sha256_hex = (value: string) =>
  createHash("sha256").update(value, "utf8").digest("hex");
const DAY = 24 * 60 * 60 * 1000;
const ctx = { waitUntil: vi.fn(), passThroughOnException: vi.fn() };

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  sent.length = 0;
  vi.spyOn(console, "info").mockImplementation(() => {});
  await db().delete(queue_dedupe);
  await db().delete(connector_photo_links);
  await db().delete(hosted_photo_links);
  await db().delete(connector_idempotency);
  await db().delete(connector_keys);
  await db().delete(connector_codes);
  await db().delete(npos);
  await db().delete(user);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("scheduled connector-sweep", () => {
  test("clears expired codes, old revoked keys, idle keys, and day-old idempotency rows via the Cloudflare trigger", async () => {
    const at = Date.UTC(2026, 11, 17, 3, 0);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at);

    const npo = (await seed_npo(db(), {
      name: "Alpha",
      registration_number: "EIN-A",
    }))!;
    const owner = (await seed_user(db(), "ada@test.com", "Ada", "Lovelace"))!;

    await db()
      .insert(connector_keys)
      .values([
        {
          id: "key-revoked-old",
          npo_id: npo.id,
          key_hash: sha256_hex("revoked-old"),
          prefix: "bgc_old0",
          last4: "old0",
          allowed_by: owner.id,
          created_at: new Date(at - 120 * DAY).toISOString(),
          revoked_at: new Date(at - 31 * DAY).toISOString(),
        },
        {
          id: "key-revoked-recent",
          npo_id: npo.id,
          key_hash: sha256_hex("revoked-recent"),
          prefix: "bgc_rec0",
          last4: "rec0",
          allowed_by: owner.id,
          created_at: new Date(at - 40 * DAY).toISOString(),
          revoked_at: new Date(at - 10 * DAY).toISOString(),
        },
        {
          id: "key-idle",
          npo_id: npo.id,
          key_hash: sha256_hex("idle"),
          prefix: "bgc_idle",
          last4: "idle",
          allowed_by: owner.id,
          created_at: new Date(at).toISOString(),
          last_used_at: new Date(at - 91 * DAY).toISOString(),
        },
        {
          id: "key-unused-idle",
          npo_id: npo.id,
          key_hash: sha256_hex("unused-idle"),
          prefix: "bgc_un00",
          last4: "un00",
          allowed_by: owner.id,
          created_at: new Date(at - 91 * DAY).toISOString(),
          last_used_at: null,
        },
        {
          id: "key-live",
          npo_id: npo.id,
          key_hash: sha256_hex("live"),
          prefix: "bgc_live",
          last4: "live",
          allowed_by: owner.id,
          created_at: new Date(at - 200 * DAY).toISOString(),
          last_used_at: new Date(at).toISOString(),
        },
      ]);

    await db()
      .insert(connector_codes)
      .values([
        {
          code_hash: sha256_hex("expired-code"),
          npo_id: npo.id,
          allowed_by: owner.id,
          iss: "https://app.example",
          expires_at: new Date(at - 1000).toISOString(),
        },
        {
          code_hash: sha256_hex("fresh-code"),
          npo_id: npo.id,
          allowed_by: owner.id,
          iss: "https://app.example",
          expires_at: new Date(at + 10 * 60 * 1000).toISOString(),
        },
      ]);

    await db()
      .insert(connector_idempotency)
      .values([
        {
          key_id: "key-live",
          idem_key: "old-request",
          request_hash: sha256_hex("old-request"),
          status: "pending",
          created_at: new Date(at - 25 * 60 * 60 * 1000).toISOString(),
        },
        {
          key_id: "key-live",
          idem_key: "fresh-request",
          request_hash: sha256_hex("fresh-request"),
          status: "pending",
          created_at: new Date(at - 60 * 60 * 1000).toISOString(),
        },
      ]);

    await run_scheduled("0 3 * * *", ctx, at);
    expect(sent).toEqual([
      { kind: "cron-tick", payload: { job: "connector-sweep", at } },
    ]);

    const ack = vi.fn();
    const retry = vi.fn();
    await run_queue(
      {
        queue: "test",
        messages: [{ id: "m1", attempts: 1, body: sent[0], ack, retry }],
      },
      ctx
    );

    expect(ack).toHaveBeenCalledOnce();
    expect(retry).not.toHaveBeenCalled();

    const keys = await db().select().from(connector_keys);
    expect(keys.map((row) => row.id).sort()).toEqual([
      "key-idle",
      "key-live",
      "key-revoked-recent",
      "key-unused-idle",
    ]);
    expect(
      keys.find((row) => row.id === "key-idle")?.revoked_at
    ).not.toBeNull();
    expect(
      keys.find((row) => row.id === "key-unused-idle")?.revoked_at
    ).not.toBeNull();
    expect(
      keys.find((row) => row.id === "key-revoked-recent")?.revoked_at
    ).not.toBeNull();
    expect(keys.find((row) => row.id === "key-live")?.revoked_at).toBeNull();

    const codes = await db().select().from(connector_codes);
    expect(codes.map((row) => row.code_hash)).toEqual([
      sha256_hex("fresh-code"),
    ]);

    const idem = await db().select().from(connector_idempotency);
    expect(idem.map((row) => row.idem_key)).toEqual(["fresh-request"]);
  });
});
