// the partner-event write of api.chariot-webhook, on pglite. the sibling
// api.chariot-webhook.test.ts mocks every query, so it cannot make an event
// write fail inside the settle's own transaction; this one can.

import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const get_grant_mock = vi.hoisted(() => vi.fn());
const enqueue_mock = vi.hoisted(() => vi.fn());
const schedule_mock = vi.hoisted(() => vi.fn());
const report_error_mock = vi.hoisted(() => vi.fn());

vi.mock("$/env", () => ({
  chariot: { signing_key: "whsec-test" },
  // seals the partner key `seed_partner` mints; .env.test carries it
  app: { api_encryption_key: process.env.APP_API_ENCRYPTION_KEY },
  stage: "test",
}));
vi.mock("$/kit/chariot", () => ({ chariot: { get_grant: get_grant_mock } }));
vi.mock("$/kit/queue", () => ({
  enqueue: enqueue_mock,
  schedule: schedule_mock,
}));
vi.mock("$/kit/slack", () => ({ aws_monitor: { send_alert: vi.fn() } }));
vi.mock("#/errors/report", () => ({
  report_error: report_error_mock,
  report_resp: (e: any) => new Response(e?.message ?? "error", { status: 500 }),
}));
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

const { action } = await import("./api.chariot-webhook");
const { create_test_db } = await import("$/pg/test-utils/pglite");
const { reconcile_events } = await import("$/partner/reconcile");
const { donation_put } = await import("$/pg/queries/donation");
const { donations } = await import("$/pg/schema/donation");
const { npos } = await import("$/pg/schema/npo");
const { partner_events, partner_keys, partner_payments, partner_tenants } =
  await import("$/pg/schema/partner");
const { seed_npo } = await import("#/__tests__/fixtures/funds");
const { events_of, seed_partner, with_events_broken } = await import(
  "#/__tests__/fixtures/partner"
);

const db = () => test_db.current!.db;

const T = "2026-09-23T00:00:00.000Z";
const GRANT_ID = "grant-ev";
const DON_ID = "don-ev";

const deliver = () => {
  const body = JSON.stringify({
    id: "ev-1",
    category: "grant.updated",
    associated_object_type: "grant",
    associated_object_id: GRANT_ID,
  });
  const sig = createHmac("sha256", "whsec-test")
    .update(`${T}.${body}`)
    .digest("hex");
  return action({
    request: new Request("https://x/api/chariot-webhook", {
      method: "POST",
      body,
      headers: { "chariot-webhook-signature": `t=${T},v1=${sig}` },
    }),
  } as any) as Promise<Response>;
};

/** partner events pushed after a commit, through `schedule` */
const partner_pushes = () =>
  schedule_mock.mock.calls.flat().filter((m: any) => m.id === "partner-event");

let npo_id: number;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  vi.clearAllMocks();
  enqueue_mock.mockResolvedValue(undefined);
  schedule_mock.mockResolvedValue(undefined);
  await db().delete(partner_events);
  await db().delete(partner_payments);
  await db().delete(partner_keys);
  await db().delete(partner_tenants);
  await db().delete(donations);
  await db().delete(npos);
  npo_id = (await seed_npo(db(), { registration_number: "EIN-CH-EV" }))!.id;
  const now = "2026-01-01T00:00:00.000Z";
  await donation_put(
    db() as any,
    {
      id: DON_ID,
      upusd: 1,
      status: "intent",
      amount: { base: 100, tip: 0, fee_allowance: 0 },
      currency: "USD",
      frequency: "one-time",
      source: "bg-marketplace",
      via: "chariot",
      via_extra: GRANT_ID,
      to_id: npo_id.toString(),
      to_name: "CH Test NPO",
      to_type: "npo",
      to_tip_allowed: false,
      to_members: [],
      from_email: "donor@test.com",
      from_name: "Jane Donor",
      created_at: now,
      updated_at: now,
    } as any
  );
  await seed_partner(db(), { npo_id, donation_id: DON_ID });
  // a partner's payment holds its grant id, which is how the route finds it
  await db()
    .update(partner_payments)
    .set({ grant_id: GRANT_ID })
    .where(eq(partner_payments.donation_id, DON_ID));
});

const grant = (status: string) => ({
  id: GRANT_ID,
  status,
  amount: 10_000,
  feeDetail: { total: 300 },
});

describe("a partner site's DAF payment", () => {
  it("is told it settled, once, and the push follows the commit", async () => {
    get_grant_mock.mockResolvedValue(grant("Completed"));

    const res = await deliver();

    expect(res.status).toBe(200);
    expect(await events_of(db(), npo_id)).toEqual([
      expect.objectContaining({ type: "payment.settled" }),
    ]);
    expect(partner_pushes()).toHaveLength(1);
  });

  it("settles when its event can't be written, and the sweep rebuilds the event once", async () => {
    get_grant_mock.mockResolvedValue(grant("Completed"));

    const res = await with_events_broken(db(), () => deliver());

    expect(res.status).toBe(200);
    const [don] = await db().select().from(donations);
    expect(don!.status).toBe("settled");
    expect(await events_of(db(), npo_id)).toEqual([]);
    expect(partner_pushes()).toEqual([]);

    expect(await reconcile_events(db() as never)).toBe(1);
    expect(await reconcile_events(db() as never)).toBe(0);

    expect(await events_of(db(), npo_id)).toEqual([
      expect.objectContaining({
        type: "payment.settled",
        data: expect.objectContaining({ id: DON_ID, status: "succeeded" }),
      }),
    ]);
    expect(partner_pushes()).toHaveLength(1);
  });

  it("cancels when its event can't be written, and the sweep rebuilds the event once", async () => {
    get_grant_mock.mockResolvedValue(grant("Canceled"));

    const res = await with_events_broken(db(), () => deliver());

    expect(res.status).toBe(202);
    const [don] = await db().select().from(donations);
    expect(don!.status).toBe("cancelled");
    expect(await events_of(db(), npo_id)).toEqual([]);

    expect(await reconcile_events(db() as never)).toBe(1);
    expect(await reconcile_events(db() as never)).toBe(0);

    expect(await events_of(db(), npo_id)).toEqual([
      expect.objectContaining({
        type: "payment.expired",
        data: expect.objectContaining({ reason: "grant_canceled" }),
      }),
    ]);
    expect(partner_pushes()).toHaveLength(1);
  });
});
