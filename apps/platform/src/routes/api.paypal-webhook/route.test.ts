// the "two deliveries race" tests run on pglite, a single connection: two
// db.transaction() calls queue rather than overlap. they prove the guard reads
// committed state under the tx, not that the order row's lock contends.

import { execFileSync } from "node:child_process";
import { createSign, generateKeyPairSync, type KeyObject } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import { crc32 } from "node:zlib";
import { eq, sql } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { DbOrTx } from "$/pg/queries/helpers";
import type { TestDb } from "$/pg/test-utils/pglite";
import { is_current } from "./cert-dates";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const enqueue_mock = vi.hoisted(() => vi.fn());
const report_error_mock = vi.hoisted(() => vi.fn());
const report_degraded_mock = vi.hoisted(() => vi.fn());
const sentry_capture_mock = vi.hoisted(() => vi.fn());
const get_order_mock = vi.hoisted(() => vi.fn());
const get_subscription_mock = vi.hoisted(() => vi.fn());
const get_plan_mock = vi.hoisted(() => vi.fn());
const capture_order_mock = vi.hoisted(() => vi.fn());
const schedule_mock = vi.hoisted(() => vi.fn());
const send_alert_mock = vi.hoisted(() => vi.fn());
const reverse_charge_mock = vi.hoisted(() => vi.fn());
const get_capture_mock = vi.hoisted(() => vi.fn());
const get_sale_mock = vi.hoisted(() => vi.fn());
const cancel_subscription_mock = vi.hoisted(() => vi.fn());
/** runs on the lock's own tx just before it is taken — a write that commits
 * between the handler's first read and the lock */
const before_lock = vi.hoisted(() => ({
  current: null as null | ((tx: any, id: string) => Promise<void>),
}));

vi.mock("@/errors/report", () => ({
  report_error: report_error_mock,
  report_degraded: report_degraded_mock,
  report_resp: (e: any) => new Response(e?.message ?? "error", { status: 500 }),
}));
vi.mock("@sentry/core", async (io) => ({
  ...(await io<typeof import("@sentry/core")>()),
  captureException: sentry_capture_mock,
}));
/** read by the route once, at import — a change reaches only a fresh import */
const paypal_env = vi.hoisted(() => ({
  webhook_id: "wh-1",
  client_id: "c",
  client_secret: "s",
  api_url: "https://api-m.sandbox.paypal.com",
  web_url: "https://www.sandbox.paypal.com",
}));
vi.mock("$/env", () => ({
  paypal: paypal_env,
  // seals the partner key `seed_partner` mints; .env.test carries it
  app: { api_encryption_key: process.env.APP_API_ENCRYPTION_KEY },
  stage: "production",
  base_url: "https://www.better.giving",
}));
vi.mock("$/kit/paypal", () => ({
  paypal: {
    get_order: get_order_mock,
    get_subscription: get_subscription_mock,
    get_plan: get_plan_mock,
    capture_order: capture_order_mock,
    get_capture: get_capture_mock,
    get_sale: get_sale_mock,
    cancel_subscription: cancel_subscription_mock,
  },
}));
vi.mock("$/kit/queue", () => ({
  enqueue: enqueue_mock,
  schedule: schedule_mock,
}));
// the reversal is `reverse.test.ts`'s ground; here it is the boundary, which
// a block sizing a share on pglite hands back to the real entry
vi.mock("$/refund/reverse", async (io) => ({
  ...(await io<typeof import("$/refund/reverse")>()),
  reverse_charge: reverse_charge_mock,
}));
vi.mock("$/kit/slack", () => ({
  fiat_monitor: { send_alert: send_alert_mock },
}));
vi.mock("$/pg/queries/donation", async (io) => {
  const actual = await io<typeof import("$/pg/queries/donation")>();
  return {
    ...actual,
    donation_settle_state_locked: async (tx: any, id: string) => {
      await before_lock.current?.(tx, id);
      return actual.donation_settle_state_locked(tx, id);
    },
  };
});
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

const { action } = await import("./route");
const { PayPalApiError } = await import("@better-giving/paypal");
const { report_error: real_report_error } =
  await vi.importActual<typeof import("@/errors/report")>("@/errors/report");
const { donation_get, donation_put, donation_update } =
  await import("$/pg/queries/donation");
const { create_test_db } = await import("$/pg/test-utils/pglite");
const { dists } = await import("$/pg/schema/dist");
const {
  donation_donors,
  donation_recipients,
  donation_settlements,
  donations,
} = await import("$/pg/schema/donation");
const { currency_rates } = await import("$/pg/schema/country");
const { npos } = await import("$/pg/schema/npo");
const { user } = await import("$/pg/schema/auth");
const { campaign_members, campaigns } = await import("$/pg/schema/campaign");
const { PLACEHOLDER_EMAIL } = await import("@/donations/schema");
const { subscriptions } = await import("$/pg/schema/subscription");
const { partner_payments, partner_recurring } =
  await import("$/pg/schema/partner");
const { owed_amounts, owed_entries } = await import("$/pg/schema/owed");
const { owed_for_donation } = await import("$/pg/queries/owed");
const { loss_log_list } = await import("$/pg/queries/revenue");
const { takes_of } = await import("$/pg/queries/take");
const { taken_of } = await import("$/refund/takes");
const { payouts } = await import("$/pg/schema/payout");
const { reverse_charge: real_reverse_charge } =
  await vi.importActual<typeof import("$/refund/reverse")>("$/refund/reverse");
const { donation_disputes } = await import("$/pg/schema/dispute");
const { donation_takes } = await import("$/pg/schema/take");
const { bal_txs } = await import("$/pg/schema/bal-tx");
const { loss_logs } = await import("$/pg/schema/revenue");
const { balance_of, disputes_of, PAID_GRANT, seed_card_gift } =
  await import("$/__tests__/fixtures/card-gift");
const { events_of, seed_partner, seed_partner_recurring, with_events_broken } =
  await import("$/__tests__/fixtures/partner");
const { payment_of } = await import("$/partner/payment-read");
const { reconcile_events } = await import("$/partner/reconcile");
const { retry_stops } = await import("$/partner/recurring-stop");

const db = () => test_db.current!.db;

/** the gift's held processor stop, with every one brought due */
const held_stop = async () => {
  await db()
    .update(partner_recurring)
    .set({ stop_next_at: new Date(Date.now() - 1000).toISOString() });
  const [rec] = await db().select().from(partner_recurring);
  return rec!;
};

const ORDER_ID = "don-pp-1";
const CAPTURE_ID = "capture-1";
const SALE_ID = "sale-1";
const SUBS_ID = "I-SUBS-1";
const CAPTURE_EV_ID = "WH-CAPTURE-1";

interface ISigner {
  key: KeyObject;
  pem: string;
}

/** a key pair and a self-signed cert for it, via the openssl cli — node can
 * parse an X.509 cert but not issue one */
const self_signed = (
  subject: string,
  type: "rsa" | "ed25519" = "rsa"
): ISigner => {
  const { privateKey } =
    type === "rsa"
      ? generateKeyPairSync("rsa", { modulusLength: 2048 })
      : generateKeyPairSync("ed25519");
  const dir = mkdtempSync(join(tmpdir(), "paypal-webhook-test-"));
  try {
    const key_file = join(dir, "key.pem");
    writeFileSync(
      key_file,
      privateKey.export({ type: "pkcs8", format: "pem" }) as string
    );
    const pem = execFileSync(
      "openssl",
      [
        "req",
        "-new",
        "-x509",
        "-key",
        key_file,
        "-subj",
        subject,
        "-days",
        "2",
      ],
      { encoding: "utf8" }
    );
    return { key: privateKey, pem };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

// issued in beforeAll, under its 30s timeout: rsa keygen + openssl are slow
let PAYPAL: ISigner;
/** holds a cert whose subject claims to be paypal's — only the url stops it */
let IMPOSTOR: ISigner;
/** a well-formed cert that is not paypal's signing cert */
let STRANGER: ISigner;
/** paypal's subject on a key type the route's sha256 verifier cannot use */
let ED25519: ISigner;

const CERT_URL =
  "https://api.sandbox.paypal.com/v1/notifications/certs/CERT-360caa42-fca2a594-ab66f33d";
/** the fetch stub serves IMPOSTOR's cert here, PAYPAL's everywhere else */
const IMPOSTOR_CERT_URL =
  "https://attacker.example/v1/notifications/certs/CERT-1";

/** `headers` overrides the defaults; a null drops that header. the body is
 * signed over the final headers, as paypal does, with `signer`'s key; a string
 * `ev` is sent as the raw body */
const deliver = (
  ev: Record<string, unknown> | string,
  headers: Record<string, string | null> = {},
  signer: ISigner = PAYPAL,
  route: typeof action = action
) => {
  const body = typeof ev === "string" ? ev : JSON.stringify(ev);
  const unsigned: Record<string, string | null> = {
    "paypal-transmission-id": "t-1",
    "paypal-transmission-time": "2026-01-01T00:00:00Z",
    "paypal-cert-url": CERT_URL,
    ...headers,
  };
  const message = [
    unsigned["paypal-transmission-id"],
    unsigned["paypal-transmission-time"],
    "wh-1",
    crc32(body),
  ].join("|");
  const merged = {
    "paypal-transmission-sig": createSign("SHA256")
      .update(message)
      .sign(signer.key, "base64"),
    ...unsigned,
  };
  return route({
    request: new Request("https://x/api/paypal-webhook", {
      method: "POST",
      body,
      headers: Object.entries(merged).filter(
        (e): e is [string, string] => e[1] !== null
      ),
    }),
  } as any) as Promise<Response>;
};

/** paypal's own copy of the capture — what the route settles from */
const capture_copy = () => ({
  id: CAPTURE_ID,
  status: "COMPLETED",
  amount: { value: "100.00", currency_code: "USD" },
  create_time: "2026-01-02T00:00:00.000Z",
  custom_id: ORDER_ID,
  seller_receivable_breakdown: {
    gross_amount: { value: "100", currency_code: "USD" },
    net_amount: { value: "96.5", currency_code: "USD" },
    paypal_fee: { value: "3.5", currency_code: "USD" },
  },
});

/** the event announcing it. its amounts are decoys that disagree with
 * paypal's copy, so a settle read off the event body fails every assertion */
const capture_ev = () => ({
  id: CAPTURE_EV_ID,
  event_type: "PAYMENT.CAPTURE.COMPLETED",
  resource: {
    id: CAPTURE_ID,
    create_time: "2026-01-02T00:00:00.000Z",
    custom_id: ORDER_ID,
    seller_receivable_breakdown: {
      gross_amount: { value: "1", currency_code: "USD" },
      net_amount: { value: "1", currency_code: "USD" },
      paypal_fee: { value: "0", currency_code: "USD" },
    },
  },
});

/** delivers the capture event with `copy` as paypal's copy of the capture */
const deliver_capture = (copy: object) => {
  get_capture_mock.mockResolvedValue(copy);
  return deliver(capture_ev());
};

/** paypal's own copy of the sale */
const sale_copy = () => ({
  id: SALE_ID,
  state: "completed",
  create_time: "2026-01-02T00:00:00.000Z",
  billing_agreement_id: SUBS_ID,
  transaction_fee: { value: "3.5" },
  amount: { total: "100", currency: "USD" },
});

/** the event announcing it, with decoy amounts as for a capture */
const sale_ev = () => ({
  event_type: "PAYMENT.SALE.COMPLETED",
  resource: {
    id: SALE_ID,
    create_time: "2026-01-02T00:00:00.000Z",
    billing_agreement_id: SUBS_ID,
    transaction_fee: { value: "0" },
    amount: { total: "1", currency: "USD" },
  },
});

let npo_id: number;

const seed_donation = async (o: Record<string, unknown> = {}) => {
  const now = "2026-01-01T00:00:00.000Z";
  await donation_put(
    db() as any,
    {
      id: ORDER_ID,
      upusd: 1,
      status: "intent",
      amount: { base: 100, tip: 0, fee_allowance: 0 },
      currency: "USD",
      frequency: "one-time",
      source: "bg-marketplace",
      via: "paypal",
      to_id: npo_id.toString(),
      to_name: "PP Test NPO",
      to_type: "npo",
      to_tip_allowed: false,
      to_members: [],
      from_email: "donor@test.com",
      from_name: "Jane Donor",
      created_at: now,
      updated_at: now,
      ...o,
    } as any
  );
};

/** the row `settle_npo` inserts once a settle's distribution message lands */
const seed_dist = async (donation_id: string) => {
  await db()
    .insert(dists)
    .values({
      id: `dist-${donation_id}`,
      donation_id,
      status: "settled",
      date_created: "2026-01-02T00:00:00.000Z",
      to_id: npo_id,
      amount_denom: "USD",
      net: 96.5,
    });
};

const settlements = () => db().select().from(donation_settlements);
/** the queue's dedupe keys of the nth enqueue — what makes a re-send a no-op */
const dedupes = (nth: number): string[] =>
  enqueue_mock.mock.calls.at(nth)!.map((m: any) => m.dedupe);
const all_kinds = () =>
  enqueue_mock.mock.calls.flat().map((m: any) => m.id as string);
/** partner events pushed after a commit, through `schedule` */
const partner_pushes = () =>
  schedule_mock.mock.calls.flat().filter((m: any) => m.id === "partner-event");

beforeAll(async () => {
  test_db.current = await create_test_db();
  PAYPAL = self_signed(
    "/O=PayPal, Inc./CN=messageverificationcerts.sandbox.paypal.com"
  );
  IMPOSTOR = self_signed(
    "/O=PayPal, Inc./CN=messageverificationcerts.sandbox.paypal.com"
  );
  STRANGER = self_signed("/CN=certs.example.com");
  ED25519 = self_signed(
    "/O=PayPal, Inc./CN=messageverificationcerts.sandbox.paypal.com",
    "ed25519"
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async (url: string | URL) =>
        new Response(
          String(url) === IMPOSTOR_CERT_URL ? IMPOSTOR.pem : PAYPAL.pem
        )
    )
  );
}, 30_000);

afterAll(async () => {
  vi.unstubAllGlobals();
  await test_db.current?.client.close();
});

beforeEach(async () => {
  vi.clearAllMocks();
  before_lock.current = null;
  enqueue_mock.mockResolvedValue(undefined);
  schedule_mock.mockResolvedValue(undefined);
  // what a reversal answers is each test's to say; the blocks on the real
  // entry judge the outcome
  reverse_charge_mock.mockResolvedValue({
    status: "reversed",
    dists: 1,
    applied: 1,
    owed_msgs: [],
    has_loss: false,
  });
  get_capture_mock.mockImplementation(async (id: string) => ({
    ...capture_copy(),
    id,
  }));
  get_sale_mock.mockImplementation(async (id: string) => ({
    ...sale_copy(),
    id,
  }));
  get_subscription_mock.mockResolvedValue({
    id: SUBS_ID,
    plan_id: "P-1",
    status: "ACTIVE",
    custom_id: ORDER_ID,
    create_time: "2026-01-01T00:00:00.000Z",
    update_time: "2026-01-01T00:00:00.000Z",
    subscriber: { email_address: "donor@test.com", name: { given_name: "J" } },
    billing_info: { next_billing_time: "2026-02-01T00:00:00.000Z" },
  });
  get_plan_mock.mockResolvedValue({
    id: "P-1",
    product_id: "PROD-1",
    billing_cycles: [
      { frequency: { interval_unit: "MONTH", interval_count: 1 } },
    ],
  });

  await db().delete(owed_amounts);
  await db().delete(bal_txs);
  await db().delete(loss_logs);
  await db().delete(donation_disputes);
  await db().delete(donation_takes);
  await db().delete(payouts);
  await db().delete(dists);
  await db().delete(donation_settlements);
  await db().delete(donation_donors);
  await db().delete(donation_recipients);
  await db().delete(partner_payments);
  await db().delete(donations);
  await db().delete(subscriptions);
  await db().delete(campaign_members);
  await db().delete(campaigns);
  await db().delete(npos);
  const [npo] = await db()
    .insert(npos)
    .values({
      registration_number: "EIN-PP-TEST",
      name: "PP Test NPO",
      endow_designation: "Charity",
      overview_pt: "[]",
      hq_country: "United States",
      published: true,
      active: true,
      allocation: { liq: 0, lock: 0, cash: 100 },
    })
    .returning();
  npo_id = npo!.id;
});

describe("PAYMENT.CAPTURE.COMPLETED", () => {
  it("settles a capture in yen at the dollars paypal exchanged it for", async () => {
    await seed_donation({
      currency: "JPY",
      upusd: 150,
      amount: { base: 10_000, tip: 0, fee_allowance: 0 },
    });
    const yen = (value: string) => ({ value, currency_code: "JPY" });

    await deliver_capture({
      ...capture_copy(),
      amount: yen("10000"),
      seller_receivable_breakdown: {
        gross_amount: yen("10000"),
        paypal_fee: yen("490"),
        net_amount: yen("9510"),
        receivable_amount: { value: "63.40", currency_code: "USD" },
        exchange_rate: {
          value: "0.0066666667",
          source_currency: "JPY",
          target_currency: "USD",
        },
      },
    });

    const { settlement } = (await donation_get(ORDER_ID))!;
    expect(settlement!.currency).toBe("USD");
    expect(settlement!.net).toBeCloseTo(63.4, 4);
    expect(settlement!.fee).toBeCloseTo(3.2667, 4);
  });

  it("settles one capture once when two deliveries race", async () => {
    await seed_donation();

    const [a, b] = await Promise.all([
      deliver(capture_ev()),
      deliver(capture_ev()),
    ]);

    expect([a.status, b.status]).toEqual([200, 200]);
    const bodies = [await a.text(), await b.text()];
    expect(bodies.filter((t) => t === "already processed")).toHaveLength(1);

    expect(await settlements()).toHaveLength(1);
    const don = await donation_get(ORDER_ID);
    expect(don!.status).toBe("settled");
    expect(don!.settlement!.id).toBe(CAPTURE_ID);
    // the loser recomputes the winner's messages — same dedupe keys, so qstash
    // drops the repeat
    expect(dedupes(1)).toEqual(dedupes(0));
    expect(all_kinds()).toEqual([
      "don-sttl-dist",
      "don-sttl-receipt",
      "don-sttl-dist",
      "don-sttl-receipt",
    ]);
  });

  describe("a partner site's payment", () => {
    it("is told it settled", async () => {
      await seed_donation();
      await seed_partner(db(), { npo_id, donation_id: ORDER_ID });

      const res = await deliver(capture_ev());

      expect(res.status).toBe(200);
      expect(await events_of(db(), npo_id)).toEqual([
        expect.objectContaining({
          type: "payment.settled",
          data: expect.objectContaining({
            occurred_at: "2026-01-02T00:00:00.000Z",
          }),
        }),
      ]);
      expect(partner_pushes()).toHaveLength(1);
    });

    it("settles when its event can't be written, answers 200, and the partner sweep writes the event later, once", async () => {
      await seed_donation();
      await seed_partner(db(), { npo_id, donation_id: ORDER_ID });

      const res = await with_events_broken(db(), () => deliver(capture_ev()));

      expect(res.status).toBe(200);
      const [don] = await db().select().from(donations);
      expect(don!.status).toBe("settled");
      expect(await events_of(db(), npo_id)).toEqual([]);
      expect(partner_pushes()).toEqual([]);

      expect(await reconcile_events(db() as unknown as DbOrTx)).toBe(1);
      expect(await reconcile_events(db() as unknown as DbOrTx)).toBe(0);

      expect(await events_of(db(), npo_id)).toEqual([
        expect.objectContaining({ type: "payment.settled" }),
      ]);
      // the rebuilt event goes out: queued once, and the second run queues none
      expect(partner_pushes()).toHaveLength(1);
    });

    it("hears nothing more from a redelivered capture", async () => {
      await seed_donation();
      await seed_partner(db(), { npo_id, donation_id: ORDER_ID });
      await deliver(capture_ev());
      schedule_mock.mockClear();

      const res = await deliver(capture_ev());

      expect(await res.text()).toBe("already processed");
      expect(await events_of(db(), npo_id)).toHaveLength(1);
      expect(partner_pushes()).toEqual([]);
    });
  });

  it("re-queues a settled capture's messages on redelivery", async () => {
    await seed_donation();
    await deliver(capture_ev());
    enqueue_mock.mockClear();

    const res = await deliver(capture_ev());

    expect(res.status).toBe(200);
    expect(enqueue_mock).toHaveBeenCalledOnce();
    expect(all_kinds()).toEqual(["don-sttl-dist", "don-sttl-receipt"]);
  });

  it("leaves a donation refunded before the lock unsettled", async () => {
    await seed_donation();
    before_lock.current = async (tx, id) => {
      await donation_update(tx, id, { status: "refunded" });
    };

    const res = await deliver(capture_ev());

    expect(res.status).toBe(200);
    expect(await settlements()).toHaveLength(0);
    expect((await donation_get(ORDER_ID))!.status).toBe("refunded");
    expect(enqueue_mock).not.toHaveBeenCalled();
  });

  it("acknowledges a redelivered capture of a donation refunded since it settled, settling and queuing nothing more", async () => {
    await seed_donation();
    await deliver(capture_ev());
    await donation_update(db() as any, ORDER_ID, { status: "refunded" });
    enqueue_mock.mockClear();

    const res = await deliver(capture_ev());

    expect(res.status).toBe(200);
    expect(await settlements()).toHaveLength(1);
    expect((await donation_get(ORDER_ID))!.status).toBe("refunded");
    expect(enqueue_mock).not.toHaveBeenCalled();
  });

  it("re-queues the receipt when the distribution landed and it did not", async () => {
    await seed_donation();
    await deliver(capture_ev());
    await seed_dist(ORDER_ID);
    enqueue_mock.mockClear();

    const res = await deliver(capture_ev());

    expect(res.status).toBe(200);
    expect(all_kinds()).toContain("don-sttl-receipt");
  });

  it("settles a capture paypal charged no fee at its gross", async () => {
    await seed_donation();
    const resource = {
      ...capture_copy(),
      seller_receivable_breakdown: {
        gross_amount: { value: "100", currency_code: "USD" },
      },
    };

    const res = await deliver_capture(resource);

    expect(res.status).toBe(200);
    expect(report_error_mock).not.toHaveBeenCalled();
    expect(await settlements()).toEqual([
      expect.objectContaining({ sttl_id: CAPTURE_ID, net: 100, fee: 0 }),
    ]);
  });

  it("takes platform fees out of a net paypal left off the capture", async () => {
    await seed_donation();
    const resource = {
      ...capture_copy(),
      seller_receivable_breakdown: {
        gross_amount: { value: "100", currency_code: "USD" },
        paypal_fee: { value: "3.5", currency_code: "USD" },
        platform_fees: [{ amount: { value: "2", currency_code: "USD" } }],
      },
    };

    const res = await deliver_capture(resource);

    expect(res.status).toBe(200);
    expect(await settlements()).toEqual([
      expect.objectContaining({ sttl_id: CAPTURE_ID, net: 94.5, fee: 3.5 }),
    ]);
  });

  it("settles at paypal's net whatever platform fees ride along", async () => {
    await seed_donation();
    const resource = {
      ...capture_copy(),
      seller_receivable_breakdown: {
        gross_amount: { value: "100", currency_code: "USD" },
        paypal_fee: { value: "3.5", currency_code: "USD" },
        platform_fees: [{ amount: { value: "1.85", currency_code: "EUR" } }],
        net_amount: { value: "94.5", currency_code: "USD" },
      },
    };

    const res = await deliver_capture(resource);

    expect(res.status).toBe(200);
    expect(await settlements()).toEqual([
      expect.objectContaining({ net: 94.5, fee: 3.5 }),
    ]);
  });

  it("derives a fallback net to the cent", async () => {
    await seed_donation();
    const resource = {
      ...capture_copy(),
      seller_receivable_breakdown: {
        gross_amount: { value: "50.00", currency_code: "USD" },
        paypal_fee: { value: "2.24", currency_code: "USD" },
        platform_fees: [{ amount: { value: "0.70", currency_code: "USD" } }],
      },
    };

    await deliver_capture(resource);

    expect(await settlements()).toEqual([
      expect.objectContaining({ net: 47.06 }),
    ]);
  });
});

describe("a capture whose donor email is still the placeholder", () => {
  const hours_ago = (h: number) =>
    new Date(Date.now() - h * 60 * 60 * 1000).toISOString();
  const with_order = () => {
    get_capture_mock.mockResolvedValue({
      ...capture_copy(),
      supplementary_data: { related_ids: { order_id: "ORDER-1" } },
    });
  };
  const order_refused = () => {
    with_order();
    get_order_mock.mockRejectedValue(
      new PayPalApiError("get order", 404, '{"name":"RESOURCE_NOT_FOUND"}')
    );
  };

  // no redelivery changes either answer, so waiting on one only holds the
  // donation unsettled
  it.each([
    ["paypal refuses the order", order_refused, "ORDER-1"],
    [
      "the capture names no order",
      () => get_capture_mock.mockResolvedValue(capture_copy()),
      undefined,
    ],
  ])(
    "settles at once on the placeholder when %s, reporting it as a bug",
    async (_, arrange, order_id) => {
      await seed_donation({
        from_email: PLACEHOLDER_EMAIL,
        created_at: hours_ago(0.5),
      });
      arrange();

      const res = await deliver(capture_ev());

      expect(res.status).toBe(200);
      expect(await settlements()).toHaveLength(1);
      expect((await donation_get(ORDER_ID))!.status).toBe("settled");
      expect(report_error_mock).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          message: expect.stringContaining("placeholder email"),
        }),
        {
          don_id: ORDER_ID,
          event_id: CAPTURE_EV_ID,
          capture_id: CAPTURE_ID,
          order_id,
        }
      );
      expect(report_degraded_mock).not.toHaveBeenCalled();
    }
  );

  const withheld = () => {
    with_order();
    get_order_mock.mockResolvedValue({
      id: "ORDER-1",
      payment_source: { venmo: { name: { given_name: "Val" } } },
    });
  };

  // only the checkout's paypal and venmo buttons can fund an order here
  it("reports an order with no paypal or venmo payer as a bug, not as a withheld email", async () => {
    await seed_donation({
      from_email: PLACEHOLDER_EMAIL,
      created_at: hours_ago(0.5),
    });
    with_order();
    get_order_mock.mockResolvedValue({ id: "ORDER-1", payment_source: {} });

    const res = await deliver(capture_ev());

    expect(res.status).toBe(200);
    expect((await donation_get(ORDER_ID))!.status).toBe("settled");
    expect(report_error_mock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: expect.stringContaining("placeholder email"),
      }),
      {
        don_id: ORDER_ID,
        event_id: CAPTURE_EV_ID,
        capture_id: CAPTURE_ID,
        order_id: "ORDER-1",
      }
    );
    expect(report_degraded_mock).not.toHaveBeenCalled();
  });

  it("reports the withheld email once when two deliveries race", async () => {
    await seed_donation({
      from_email: PLACEHOLDER_EMAIL,
      created_at: hours_ago(0.5),
    });
    withheld();

    await Promise.all([deliver(capture_ev()), deliver(capture_ev())]);

    expect(await settlements()).toHaveLength(1);
    expect(report_degraded_mock).toHaveBeenCalledOnce();
  });

  it("reports nothing on a donation refunded before the lock, which never settles", async () => {
    await seed_donation({
      from_email: PLACEHOLDER_EMAIL,
      created_at: hours_ago(0.5),
    });
    withheld();
    before_lock.current = async (tx, id) => {
      await donation_update(tx, id, { status: "refunded" });
    };

    const res = await deliver(capture_ev());

    expect(res.status).toBe(200);
    expect(await settlements()).toHaveLength(0);
    expect(report_degraded_mock).not.toHaveBeenCalled();
    expect(report_error_mock).not.toHaveBeenCalled();
  });

  const transient = [
    ["a 500", new PayPalApiError("get order", 500, '{"name":"INTERNAL"}')],
    ["a 429", new PayPalApiError("get order", 429, '{"name":"RATE_LIMIT"}')],
    ["a network failure", new TypeError("fetch failed")],
  ] as const;

  it.each(transient)(
    "asks for redelivery within the hour while the order read meets %s, settling and reporting nothing",
    async (_, err) => {
      await seed_donation({
        from_email: PLACEHOLDER_EMAIL,
        created_at: hours_ago(0.5),
      });
      with_order();
      get_order_mock.mockRejectedValue(err);

      const res = await deliver(capture_ev());

      expect(res.status).toBe(503);
      expect(await settlements()).toHaveLength(0);
      expect((await donation_get(ORDER_ID))!.status).toBe("intent");
      expect(enqueue_mock).not.toHaveBeenCalled();
      expect(report_error_mock).not.toHaveBeenCalled();
      expect(report_degraded_mock).not.toHaveBeenCalled();
    }
  );

  it.each(transient)(
    "settles on the placeholder after the hour while the order read meets %s, reporting it as a bug",
    async (_, err) => {
      await seed_donation({
        from_email: PLACEHOLDER_EMAIL,
        created_at: hours_ago(2),
      });
      with_order();
      get_order_mock.mockRejectedValue(err);

      const res = await deliver(capture_ev());

      expect(res.status).toBe(200);
      expect(await settlements()).toHaveLength(1);
      expect((await donation_get(ORDER_ID))!.status).toBe("settled");
      expect(report_error_mock).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          message: expect.stringContaining("placeholder email"),
          cause: err,
        }),
        {
          don_id: ORDER_ID,
          event_id: CAPTURE_EV_ID,
          capture_id: CAPTURE_ID,
          order_id: "ORDER-1",
        }
      );
      expect(report_degraded_mock).not.toHaveBeenCalled();
    }
  );

  it("settles at once, unreported, when the order paypal holds names the payer", async () => {
    await seed_donation({
      from_email: PLACEHOLDER_EMAIL,
      created_at: hours_ago(0.5),
    });
    with_order();
    get_order_mock.mockResolvedValue({
      id: "ORDER-1",
      payment_source: {
        paypal: { email_address: "payer@test.com", name: { given_name: "P" } },
      },
    });

    const res = await deliver(capture_ev());

    expect(res.status).toBe(200);
    const don = await donation_get(ORDER_ID);
    expect(don!.from_email).toBe("payer@test.com");
    expect(don!.status).toBe("settled");
    expect(report_error_mock).not.toHaveBeenCalled();
    expect(report_degraded_mock).not.toHaveBeenCalled();
  });

  // a payer may withhold their email (venmo often does), and the order's
  // payment_source is fixed once captured: no redelivery would ever add one
  it("settles at once on the placeholder, as degraded, when the payer withheld their email, keeping the name and address they gave", async () => {
    await seed_donation({
      from_email: PLACEHOLDER_EMAIL,
      from_name: "unknown unknown",
      created_at: hours_ago(0.5),
    });
    with_order();
    get_order_mock.mockResolvedValue({
      id: "ORDER-1",
      payment_source: {
        venmo: {
          name: { given_name: "Val", surname: "Mo" },
          address: {
            address_line_1: "1 Elm St",
            admin_area_2: "Austin",
            admin_area_1: "TX",
            postal_code: "78701",
            country_code: "US",
          },
        },
      },
    });

    const res = await deliver(capture_ev());

    expect(res.status).toBe(200);
    expect(await settlements()).toHaveLength(1);
    const don = await donation_get(ORDER_ID);
    expect(don!.status).toBe("settled");
    expect(don!.from_email).toBe(PLACEHOLDER_EMAIL);
    expect(don).toMatchObject({
      from_name: "Val Mo",
      from_addr_street: "1 Elm St",
      from_addr_city: "Austin",
      from_addr_state: "TX",
      from_addr_zip_code: "78701",
      from_addr_country: "US",
    });
    expect(report_error_mock).not.toHaveBeenCalled();
    expect(report_degraded_mock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: expect.stringContaining("placeholder email"),
      }),
      {
        don_id: ORDER_ID,
        event_id: CAPTURE_EV_ID,
        capture_id: CAPTURE_ID,
        order_id: "ORDER-1",
      }
    );
  });
});

// the order read is the webhook's one chance at a name or address the browser's
// capture failed to save: once settled, every redelivery short-circuits
describe("a capture whose order paypal fails to read, on a donor's real email", () => {
  const hours_ago = (h: number) =>
    new Date(Date.now() - h * 60 * 60 * 1000).toISOString();
  const order_unread = (err: unknown) => {
    get_capture_mock.mockResolvedValue({
      ...capture_copy(),
      supplementary_data: { related_ids: { order_id: "ORDER-1" } },
    });
    get_order_mock.mockRejectedValue(err);
  };
  const transient = [
    ["a 500", new PayPalApiError("get order", 500, '{"name":"INTERNAL"}')],
    ["a 429", new PayPalApiError("get order", 429, '{"name":"RATE_LIMIT"}')],
    ["a network failure", new TypeError("fetch failed")],
  ] as const;

  it.each(transient)(
    "asks for redelivery within the hour while the order read meets %s, settling and reporting nothing",
    async (_, err) => {
      await seed_donation({ created_at: hours_ago(0.5) });
      order_unread(err);

      const res = await deliver(capture_ev());

      expect(res.status).toBe(503);
      expect(await settlements()).toHaveLength(0);
      expect((await donation_get(ORDER_ID))!.status).toBe("intent");
      expect(enqueue_mock).not.toHaveBeenCalled();
      expect(report_error_mock).not.toHaveBeenCalled();
      expect(report_degraded_mock).not.toHaveBeenCalled();
    }
  );

  it.each(transient)(
    "settles on the donor's email after the hour while the order read meets %s, reporting it as a bug",
    async (_, err) => {
      await seed_donation({ created_at: hours_ago(2) });
      order_unread(err);

      const res = await deliver(capture_ev());

      expect(res.status).toBe(200);
      expect(await settlements()).toHaveLength(1);
      const don = await donation_get(ORDER_ID);
      expect(don!.status).toBe("settled");
      expect(don!.from_email).toBe("donor@test.com");
      expect(report_error_mock).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          message: expect.stringContaining("order unread"),
          cause: err,
        }),
        {
          don_id: ORDER_ID,
          event_id: CAPTURE_EV_ID,
          capture_id: CAPTURE_ID,
          order_id: "ORDER-1",
        }
      );
      expect(report_degraded_mock).not.toHaveBeenCalled();
    }
  );
});

describe("settling from paypal's copy, not the event's", () => {
  it("settles a capture onto the donation paypal names, whatever the event says", async () => {
    await seed_donation();
    await seed_donation({ id: "don-other" });
    const forged = capture_ev();
    forged.resource.custom_id = "don-other";

    const res = await deliver(forged);

    expect(res.status).toBe(200);
    expect(get_capture_mock).toHaveBeenCalledWith(CAPTURE_ID);
    expect(await settlements()).toEqual([
      expect.objectContaining({ donation_id: ORDER_ID, net: 96.5, fee: 3.5 }),
    ]);
    expect((await donation_get("don-other"))!.status).toBe("intent");
  });

  it("settles nothing on a capture paypal says is not complete", async () => {
    await seed_donation();

    const res = await deliver_capture({
      ...capture_copy(),
      status: "DECLINED",
    });

    expect(res.status).toBe(200);
    expect(report_error_mock).toHaveBeenCalledOnce();
    expect(await settlements()).toHaveLength(0);
  });

  it("settles a sale at what paypal says it sold", async () => {
    await seed_donation({ frequency: "monthly" });

    const res = await deliver(sale_ev());

    expect(res.status).toBe(200);
    expect(get_sale_mock).toHaveBeenCalledWith(SALE_ID);
    expect(await settlements()).toEqual([
      expect.objectContaining({ sttl_id: SALE_ID, net: 96.5, fee: 3.5 }),
    ]);
  });

  it("reports and asks for redelivery of a capture paypal says it cannot find", async () => {
    await seed_donation();
    get_capture_mock.mockRejectedValue(
      new PayPalApiError("get capture", 404, '{"name":"RESOURCE_NOT_FOUND"}')
    );

    const res = await deliver(capture_ev());

    expect(res.status).toBe(503);
    expect(report_error_mock).toHaveBeenCalledOnce();
    expect(await settlements()).toHaveLength(0);
  });

  it("settles a sale whose completion lands after paypal reversed it, so its reversal finds it", async () => {
    await seed_donation({ frequency: "monthly" });
    get_sale_mock.mockResolvedValue({ ...sale_copy(), state: "reversed" });

    const res = await deliver(sale_ev());

    expect(res.status).toBe(200);
    expect(await settlements()).toEqual([
      expect.objectContaining({ sttl_id: SALE_ID, net: 96.5, fee: 3.5 }),
    ]);
  });

  it("takes the subscription off the event when paypal's copy of the sale has none", async () => {
    await seed_donation({ frequency: "monthly" });
    const { billing_agreement_id: _, ...copy } = sale_copy();
    get_sale_mock.mockResolvedValue(copy);

    const res = await deliver(sale_ev());

    expect(res.status).toBe(200);
    expect(get_subscription_mock).toHaveBeenCalledWith(SUBS_ID);
    expect((await donation_get(ORDER_ID))!.settlement!.id).toBe(SALE_ID);
  });

  it("reports and asks for redelivery of a sale paypal says it cannot find", async () => {
    await seed_donation({ frequency: "monthly" });
    get_sale_mock.mockRejectedValue(
      new PayPalApiError("get sale", 404, '{"name":"INVALID_RESOURCE_ID"}')
    );

    const res = await deliver(sale_ev());

    expect(res.ok).toBe(false);
    expect(report_error_mock).toHaveBeenCalledOnce();
    expect(await settlements()).toHaveLength(0);
  });
});

describe("a lookup paypal refuses for good", () => {
  const not_found = (op: string) =>
    new PayPalApiError(op, 404, '{"name":"RESOURCE_NOT_FOUND"}');

  it("settles a capture whose order paypal cannot find, on the donor it has", async () => {
    await seed_donation();
    get_capture_mock.mockResolvedValue({
      ...capture_copy(),
      supplementary_data: { related_ids: { order_id: "ORDER-1" } },
    });
    get_order_mock.mockRejectedValue(not_found("get order"));

    const res = await deliver(capture_ev());

    expect(res.status).toBe(200);
    expect((await donation_get(ORDER_ID))!.status).toBe("settled");
  });

  it.each([
    [
      "subscription",
      () =>
        get_subscription_mock.mockRejectedValue(not_found("get subscription")),
    ],
    ["plan", () => get_plan_mock.mockRejectedValue(not_found("get plan"))],
  ])(
    "acknowledges and reports a sale whose %s paypal cannot find",
    async (_, refuse) => {
      await seed_donation({ frequency: "monthly" });
      refuse();

      const res = await deliver(sale_ev());

      expect(res.status).toBe(200);
      expect(await res.text()).toMatch(/^not routable: /);
      expect(report_error_mock).toHaveBeenCalledOnce();
      expect(await settlements()).toHaveLength(0);
    }
  );
});

describe("PAYMENT.SALE.COMPLETED", () => {
  it("settles once across a fresh cert and a cached redelivery", async () => {
    await seed_donation({ frequency: "monthly" });
    const headers = { "paypal-cert-url": `${CERT_URL}-sale-retry` };
    const event = sale_ev();

    expect((await deliver(event, headers)).status).toBe(200);
    expect((await deliver(event, headers)).status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await settlements()).toHaveLength(1);
  });

  it("lowercases and trims subscriber email on donation and subscription when sale creates the subscription", async () => {
    await seed_donation({
      frequency: "monthly",
      from_email: PLACEHOLDER_EMAIL,
    });
    get_subscription_mock.mockResolvedValueOnce({
      id: SUBS_ID,
      plan_id: "P-1",
      status: "ACTIVE",
      custom_id: ORDER_ID,
      create_time: "2026-01-01T00:00:00.000Z",
      update_time: "2026-01-01T00:00:00.000Z",
      subscriber: {
        email_address: "  Sale.Sub@Test.COM  ",
        name: { given_name: "J" },
      },
      billing_info: { next_billing_time: "2026-02-01T00:00:00.000Z" },
    });

    const res = await deliver(sale_ev());

    expect(res.status).toBe(200);
    expect((await db().select().from(subscriptions))[0]!.from_id).toBe(
      "sale.sub@test.com"
    );
    expect((await donation_get(ORDER_ID))!.from_email).toBe(
      "sale.sub@test.com"
    );
  });

  it("treats a whitespace-only subscriber email as unroutable on sale completion", async () => {
    await seed_donation({
      frequency: "monthly",
      from_email: PLACEHOLDER_EMAIL,
    });
    get_subscription_mock.mockResolvedValueOnce({
      id: SUBS_ID,
      plan_id: "P-1",
      status: "ACTIVE",
      custom_id: ORDER_ID,
      create_time: "2026-01-01T00:00:00.000Z",
      update_time: "2026-01-01T00:00:00.000Z",
      subscriber: { email_address: "   ", name: { given_name: "J" } },
      billing_info: { next_billing_time: "2026-02-01T00:00:00.000Z" },
    });

    const res = await deliver(sale_ev());

    expect(res.status).toBe(200);
    expect(await settlements()).toHaveLength(0);
    expect(await db().select().from(subscriptions)).toHaveLength(0);
    expect(report_error_mock).toHaveBeenCalled();
  });

  it("re-queues a settled sale's messages on redelivery", async () => {
    await seed_donation({ frequency: "monthly" });
    await deliver(sale_ev());
    enqueue_mock.mockClear();

    const res = await deliver(sale_ev());

    expect(res.status).toBe(200);
    expect(all_kinds()).toEqual(["don-sttl-dist", "don-sttl-receipt"]);
  });

  it("asks for redelivery of a settled sale while paypal's api is down", async () => {
    await seed_donation({ frequency: "monthly" });
    await deliver(sale_ev());
    enqueue_mock.mockClear();
    get_subscription_mock.mockRejectedValue(new Error("paypal 503"));

    const res = await deliver(sale_ev());

    expect(res.ok).toBe(false);
    expect(enqueue_mock).not.toHaveBeenCalled();
    expect(await settlements()).toHaveLength(1);
  });

  it("answers 200 and reports a settled sale whose subscription paypal 404s", async () => {
    await seed_donation({ frequency: "monthly" });
    await deliver(sale_ev());
    enqueue_mock.mockClear();
    get_subscription_mock.mockRejectedValue(
      new PayPalApiError(
        "get subscription",
        404,
        '{"name":"RESOURCE_NOT_FOUND"}'
      )
    );

    const res = await deliver(sale_ev());

    expect(res.status).toBe(200);
    expect(enqueue_mock).not.toHaveBeenCalled();
    // reported as ours to fix: the reporter keeps any error with a 4xx
    // `status` out of sentry
    expect(report_error_mock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: expect.stringContaining(SALE_ID) }),
      { sale_id: SALE_ID, subs_id: SUBS_ID, http_status: 404 }
    );
    expect(report_error_mock.mock.calls[0]![0]).not.toHaveProperty("status");
  });

  it("asks for redelivery of a settled sale while paypal rate-limits the lookup", async () => {
    await seed_donation({ frequency: "monthly" });
    await deliver(sale_ev());
    enqueue_mock.mockClear();
    get_subscription_mock.mockRejectedValue(
      new PayPalApiError("get subscription", 429, "{}")
    );

    const res = await deliver(sale_ev());

    expect(res.ok).toBe(false);
    expect(enqueue_mock).not.toHaveBeenCalled();
  });

  it("answers 200 for a settled sale whose subscription has no order id", async () => {
    await seed_donation({ frequency: "monthly" });
    await deliver(sale_ev());
    enqueue_mock.mockClear();
    const { custom_id: _, ...sub } = await get_subscription_mock();
    get_subscription_mock.mockResolvedValue(sub);

    const res = await deliver(sale_ev());

    expect(res.status).toBe(200);
    expect(report_error_mock).toHaveBeenCalled();
    expect(enqueue_mock).not.toHaveBeenCalled();
  });

  it("asks for redelivery of a sale that lands before its subscription activates", async () => {
    await seed_donation({ frequency: "monthly" });
    const { billing_info: _, ...active } = await get_subscription_mock();
    get_subscription_mock.mockResolvedValue({ ...active, status: "APPROVED" });

    const early = await deliver(sale_ev());

    expect(early.ok).toBe(false);
    expect(await settlements()).toHaveLength(0);
    expect(enqueue_mock).not.toHaveBeenCalled();

    get_subscription_mock.mockResolvedValue({
      ...active,
      status: "ACTIVE",
      billing_info: { next_billing_time: "2026-02-01T00:00:00.000Z" },
    });
    const redelivered = await deliver(sale_ev());

    expect(redelivered.status).toBe(200);
    expect((await donation_get(ORDER_ID))!.settlement!.id).toBe(SALE_ID);
  });

  it("settles a sale paypal charged no fee at its total", async () => {
    await seed_donation({ frequency: "monthly" });
    const { transaction_fee: _, ...resource } = sale_copy();
    get_sale_mock.mockResolvedValue(resource);

    const res = await deliver(sale_ev());

    expect(res.status).toBe(200);
    expect(report_error_mock).not.toHaveBeenCalled();
    expect(await settlements()).toEqual([
      expect.objectContaining({ sttl_id: SALE_ID, net: 100, fee: 0 }),
    ]);
  });

  it("derives a sale's fallback net to the cent", async () => {
    await seed_donation({ frequency: "monthly" });
    get_sale_mock.mockResolvedValue({
      ...sale_copy(),
      amount: { total: "20.20", currency: "USD" },
      transaction_fee: { value: "1.10", currency: "USD" },
    });

    await deliver(sale_ev());

    expect(await settlements()).toEqual([
      expect.objectContaining({ sttl_id: SALE_ID, net: 19.1 }),
    ]);
  });

  it("settles one first-recurring sale once when two deliveries race", async () => {
    await seed_donation({ frequency: "monthly" });

    const [a, b] = await Promise.all([deliver(sale_ev()), deliver(sale_ev())]);

    expect([a.status, b.status]).toEqual([200, 200]);
    expect(await settlements()).toHaveLength(1);
    expect(await db().select().from(donations)).toHaveLength(1);
    const don = await donation_get(ORDER_ID);
    expect(don!.status).toBe("settled");
    expect(don!.settlement!.id).toBe(SALE_ID);
    expect(all_kinds()).toEqual([
      "don-sttl-dist",
      "don-sttl-receipt",
      "don-sttl-dist",
      "don-sttl-receipt",
    ]);
  });
});

const approved_ev = () => ({
  event_type: "CHECKOUT.ORDER.APPROVED",
  resource: {
    id: "ORDER-1",
    payment_source: { paypal: { email_address: "payer@test.com" } },
    purchase_units: [{ custom_id: ORDER_ID }],
  },
});

describe("CHECKOUT.ORDER.APPROVED", () => {
  it("writes the payer and schedules a capture check, rather than racing the browser's capture", async () => {
    await seed_donation({ from_email: "anon@x.com" });
    const before = Date.now();

    const res = await deliver(approved_ev());

    expect(res.status).toBe(200);
    expect(capture_order_mock).not.toHaveBeenCalled();
    expect(schedule_mock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        id: "paypal-order-capture",
        payload: {
          order_id: "ORDER-1",
          don_id: ORDER_ID,
          scheduled_at: expect.any(String),
        },
        delay_s: expect.any(Number),
      })
    );
    // the handler tells its retries from its first attempt by this stamp
    const { scheduled_at } = schedule_mock.mock.calls[0]![0].payload;
    expect(Date.parse(scheduled_at)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(scheduled_at)).toBeLessThanOrEqual(Date.now());
    expect(schedule_mock.mock.calls[0]![0].delay_s).toBeGreaterThanOrEqual(60);
    expect((await donation_get(ORDER_ID))!.from_email).toBe("payer@test.com");
  });

  it.each([
    ["no payment source", {}],
    ["a payer with no email", { payment_source: { venmo: {} } }],
    [
      "a whitespace-only email",
      { payment_source: { paypal: { email_address: "   " } } },
    ],
  ])(
    "schedules the capture check for an order approved with %s, keeping the donor it has",
    async (_, payer) => {
      await seed_donation();
      const ev = approved_ev();
      const { payment_source: __, ...rest } = ev.resource;

      const res = await deliver({ ...ev, resource: { ...rest, ...payer } });

      expect(res.status).toBe(200);
      expect(report_error_mock).not.toHaveBeenCalled();
      expect(schedule_mock).toHaveBeenCalledOnce();
      expect((await donation_get(ORDER_ID))!.from_email).toBe("donor@test.com");
    }
  );

  it("lowercases and trims payer email on order approval", async () => {
    await seed_donation({ from_email: "anon@x.com" });
    const ev = approved_ev();
    ev.resource.payment_source.paypal.email_address = "  Payer@Test.COM  ";

    const res = await deliver(ev);

    expect(res.status).toBe(200);
    expect((await donation_get(ORDER_ID))!.from_email).toBe("payer@test.com");
  });

  it("asks for redelivery while the check can't be scheduled", async () => {
    await seed_donation();
    schedule_mock.mockRejectedValue(new Error("qstash 503"));

    const res = await deliver(approved_ev());

    expect(res.ok).toBe(false);
  });

  // a partner site's form approves in its own browser and never calls our
  // capture, so only this event's own repeats race this one and no check is
  // held back for it
  describe("a partner site's payment", () => {
    beforeEach(async () => {
      await seed_donation();
      await seed_partner(db(), { npo_id, donation_id: ORDER_ID });
    });

    it("is captured from the event, under the order's own request id", async () => {
      get_order_mock.mockResolvedValue({ id: "ORDER-1", status: "APPROVED" });
      capture_order_mock.mockResolvedValue({
        id: "ORDER-1",
        status: "COMPLETED",
      });

      const res = await deliver(approved_ev());

      expect(res.status).toBe(200);
      expect(capture_order_mock.mock.calls).toEqual([
        ["ORDER-1", "capture-ORDER-1"],
      ]);
      expect(schedule_mock).not.toHaveBeenCalled();
      expect((await donation_get(ORDER_ID))!.from_email).toBe("payer@test.com");
    });

    it("leaves an order already captured alone on redelivery", async () => {
      get_order_mock.mockResolvedValue({ id: "ORDER-1", status: "COMPLETED" });

      const res = await deliver(approved_ev());

      expect(res.status).toBe(200);
      expect(capture_order_mock).not.toHaveBeenCalled();
    });

    it("asks for redelivery while paypal can't capture, and the redelivery captures", async () => {
      get_order_mock.mockResolvedValue({ id: "ORDER-1", status: "APPROVED" });
      capture_order_mock.mockRejectedValueOnce(
        new PayPalApiError(
          "capture order",
          503,
          '{"name":"SERVICE_UNAVAILABLE"}'
        )
      );
      capture_order_mock.mockResolvedValueOnce({
        id: "ORDER-1",
        status: "COMPLETED",
      });

      const failed = await deliver(approved_ev());
      expect(failed.status).toBe(500);
      // the payer written before the capture stays
      expect((await donation_get(ORDER_ID))!.from_email).toBe("payer@test.com");

      const retried = await deliver(approved_ev());
      expect(retried.status).toBe(200);
      expect(capture_order_mock.mock.calls).toEqual([
        ["ORDER-1", "capture-ORDER-1"],
        ["ORDER-1", "capture-ORDER-1"],
      ]);
    });

    // the donor has left and only paypal's redelivery will capture: a capture
    // still failing once paypal is redelivering is ops' to look at, as the
    // checkout's fallback capture is
    const failing_capture = () => {
      get_order_mock.mockResolvedValue({ id: "ORDER-1", status: "APPROVED" });
      capture_order_mock.mockRejectedValue(
        new PayPalApiError(
          "capture order",
          503,
          '{"name":"SERVICE_UNAVAILABLE"}'
        )
      );
    };
    const sent_at = (ms_ago: number) => ({
      ...approved_ev(),
      create_time: new Date(Date.now() - ms_ago).toISOString(),
    });

    it("alerts ops when a redelivery's capture still fails", async () => {
      failing_capture();

      const res = await deliver(sent_at(2 * 60 * 60 * 1000));

      expect(res.ok).toBe(false);
      expect(send_alert_mock).toHaveBeenCalledOnce();
      expect(send_alert_mock.mock.calls[0]![0]).toMatchObject({
        type: "ERROR",
        title: expect.stringMatching(/partner/i),
      });
    });

    it("does not alert on the first delivery's failed capture", async () => {
      failing_capture();

      const res = await deliver(sent_at(0));

      expect(res.ok).toBe(false);
      expect(send_alert_mock).not.toHaveBeenCalled();
    });

    it("still asks for redelivery when the alert itself fails", async () => {
      failing_capture();
      send_alert_mock.mockRejectedValueOnce(new Error("slack down"));

      const res = await deliver(sent_at(2 * 60 * 60 * 1000));

      expect(res.ok).toBe(false);
    });

    it("alerts once per failing capture, however often paypal redelivers it, and again for another order", async () => {
      failing_capture();

      await deliver(sent_at(2 * 60 * 60 * 1000));
      await deliver(sent_at(3 * 60 * 60 * 1000));
      expect(send_alert_mock).toHaveBeenCalledOnce();

      // the gift's order replaced, under the same donation
      get_order_mock.mockResolvedValue({ id: "ORDER-2", status: "APPROVED" });
      const other = sent_at(2 * 60 * 60 * 1000);
      await deliver({
        ...other,
        resource: { ...other.resource, id: "ORDER-2" },
      });
      expect(send_alert_mock).toHaveBeenCalledTimes(2);
      expect(send_alert_mock.mock.calls[1]![0].body).toContain("ORDER-2");
    });

    it("alerts again on a later redelivery when the first alert could not be sent", async () => {
      failing_capture();
      send_alert_mock.mockRejectedValueOnce(new Error("slack down"));

      await deliver(sent_at(2 * 60 * 60 * 1000));
      await deliver(sent_at(3 * 60 * 60 * 1000));

      expect(send_alert_mock).toHaveBeenCalledTimes(2);
    });

    // the same close the gift id's retry makes for a dead order, so the site
    // holds one terminal event for the payment whichever closes it first
    it.each([
      [
        "gone",
        () =>
          get_order_mock.mockRejectedValue(
            new PayPalApiError(
              "get order",
              404,
              '{"name":"RESOURCE_NOT_FOUND"}'
            )
          ),
      ],
      [
        "voided",
        () =>
          get_order_mock.mockResolvedValue({ id: "ORDER-1", status: "VOIDED" }),
      ],
    ])(
      "expires the payment once when the approved order is %s at paypal",
      async (_, dead) => {
        dead();

        const res = await deliver(approved_ev());
        await deliver(approved_ev());

        expect(res.status).toBe(200);
        expect(capture_order_mock).not.toHaveBeenCalled();
        const events = await events_of(db(), npo_id);
        expect(events).toEqual([
          expect.objectContaining({ type: "payment.expired" }),
        ]);
        expect(events[0]!.data).toMatchObject({
          id: ORDER_ID,
          reason: "order_voided",
        });
        expect(partner_pushes()).toHaveLength(1);
        expect((await donation_get(ORDER_ID))!.status).toBe("expired");
      }
    );

    const paypal_refuses = (issue = "INSTRUMENT_DECLINED") => {
      get_order_mock.mockResolvedValue({ id: "ORDER-1", status: "APPROVED" });
      const refused = new PayPalApiError(
        "capture order",
        422,
        `{"name":"UNPROCESSABLE_ENTITY","details":[{"issue":"${issue}"}]}`
      );
      capture_order_mock.mockRejectedValue(refused);
      return refused;
    };
    /** the payment as the site's `GET /payments/{id}` reads it */
    const payment = () =>
      payment_of(db() as unknown as DbOrTx, npo_id, ORDER_ID);

    it("reports a funding source paypal refuses and answers 200, as no redelivery heals it", async () => {
      const refused = paypal_refuses();

      const res = await deliver(approved_ev());

      expect(res.status).toBe(200);
      expect(report_degraded_mock).toHaveBeenCalledExactlyOnceWith(refused, {
        order_id: "ORDER-1",
        don_id: ORDER_ID,
        issue: "INSTRUMENT_DECLINED",
      });
    });

    // a partner's paypal donation is `created`; `intent` awaits capture too
    it.each<[string, "created" | "intent"]>([
      ["INSTRUMENT_DECLINED", "created"],
      ["PAYER_ACTION_REQUIRED", "intent"],
    ])(
      "tells the site the payment failed when paypal refuses the funding (%s, donation %s), once",
      async (issue, status) => {
        await donation_update(db() as any, ORDER_ID, { status });
        paypal_refuses(issue);

        await deliver(approved_ev());
        await deliver(approved_ev());

        const events = await events_of(db(), npo_id);
        expect(events).toEqual([
          expect.objectContaining({ type: "payment.failed" }),
        ]);
        expect(events[0]!.data).toMatchObject({
          id: ORDER_ID,
          status: "failed",
          reason: issue,
        });
        expect(partner_pushes()).toHaveLength(1);
        expect(capture_order_mock).toHaveBeenCalledOnce();
        const { reason: _, ...told } = events[0]!.data;
        expect(await payment()).toEqual({
          ...told,
          occurred_at: expect.any(String),
        });
      }
    );

    // paypal leaves a refused order APPROVED, and a second capture of it can
    // take the money: the donor was told it failed and may have paid again
    it("never captures a refused order again when the donor approves it once more with a card that works", async () => {
      paypal_refuses();
      await deliver(approved_ev());
      capture_order_mock.mockResolvedValue({
        id: "ORDER-1",
        status: "COMPLETED",
      });

      const res = await deliver({ ...approved_ev(), id: "WH-APPROVED-AGAIN" });

      expect(res.status).toBe(200);
      expect(capture_order_mock).toHaveBeenCalledOnce();
      expect((await payment())!.status).toBe("failed");
      expect(partner_pushes()).toHaveLength(1);
    });

    it("tries to capture once when two notices of a refused order arrive together", async () => {
      const refused = paypal_refuses();
      // pglite is one session, so its transactions queue by themselves and no
      // outcome shows the lock. this pins what a real server relies on: the
      // payment's lock is taken before its status is read and paypal is asked
      const seen: string[] = [];
      get_order_mock.mockImplementation(async () => {
        seen.push("paypal get order");
        return { id: "ORDER-1", status: "APPROVED" };
      });
      capture_order_mock.mockImplementation(async () => {
        seen.push("paypal capture");
        throw refused;
      });
      const client = test_db.current!.client;
      const transaction = client.transaction.bind(client);
      const spy = vi.spyOn(client, "transaction").mockImplementation((work) =>
        transaction((tx) => {
          const query = tx.query.bind(tx);
          tx.query = ((text: string, params?: any[], options?: any) => {
            if (/pg_advisory_xact_lock\(/.test(text))
              seen.push(`lock ${params?.[0]}`);
            else if (text.startsWith('select "status" from "donations"'))
              seen.push("read status");
            return query(text, params, options);
          }) as typeof tx.query;
          return work(tx);
        })
      );

      const res = await Promise.all([
        deliver(approved_ev()),
        deliver(approved_ev()),
      ]);
      spy.mockRestore();

      expect(res.map((r) => r.status)).toEqual([200, 200]);
      expect(seen.slice(0, 4)).toEqual([
        `lock paypal_capture:${ORDER_ID}`,
        "read status",
        "paypal get order",
        "paypal capture",
      ]);
      expect(capture_order_mock).toHaveBeenCalledOnce();
      expect(partner_pushes()).toHaveLength(1);
    });

    it("never captures an expired payment's order", async () => {
      await donation_update(db() as any, ORDER_ID, { status: "expired" });
      get_order_mock.mockResolvedValue({ id: "ORDER-1", status: "APPROVED" });

      const res = await deliver(approved_ev());

      expect(res.status).toBe(200);
      expect(capture_order_mock).not.toHaveBeenCalled();
    });

    it("settles a refused payment when paypal reports a completed capture for it later", async () => {
      paypal_refuses();
      await deliver(approved_ev());
      expect((await payment())!.status).toBe("failed");

      const res = await deliver(capture_ev());

      expect(res.status).toBe(200);
      expect((await payment())!.status).toBe("succeeded");
      expect(all_kinds()).toEqual(["don-sttl-dist", "don-sttl-receipt"]);
      const events = await events_of(db(), npo_id);
      expect(events.map((e) => e.type).sort()).toEqual([
        "payment.failed",
        "payment.settled",
      ]);
    });

    it("never captures a paid payment's order when an approval notice for it arrives late", async () => {
      await deliver(capture_ev());
      paypal_refuses();

      await deliver(approved_ev());

      expect(capture_order_mock).not.toHaveBeenCalled();
      expect((await payment())!.status).toBe("succeeded");
      expect(await events_of(db(), npo_id)).toEqual([
        expect.objectContaining({ type: "payment.settled" }),
      ]);
    });

    it("keeps the status of a payment that closed while paypal was refusing it", async () => {
      paypal_refuses();
      before_lock.current = async (tx, id) => {
        await donation_update(tx, id, { status: "expired" });
      };

      await deliver(approved_ev());

      expect((await donation_get(ORDER_ID))!.status).toBe("expired");
      expect(await events_of(db(), npo_id)).toEqual([]);
    });

    it("asks for redelivery, and alerts ops, while paypal's refusal can't be saved", async () => {
      paypal_refuses();
      before_lock.current = async () => {
        throw new Error("connection lost");
      };

      const res = await deliver(sent_at(2 * 60 * 60 * 1000));

      expect(res.status).toBe(500);
      expect(send_alert_mock).toHaveBeenCalledOnce();
      expect(send_alert_mock.mock.calls[0]![0].body).toContain(
        "connection lost"
      );
      expect(await events_of(db(), npo_id)).toEqual([]);
      expect(partner_pushes()).toEqual([]);
    });

    it("pushes a refusal's event only once it is committed", async () => {
      paypal_refuses();
      const order: string[] = [];
      const transaction = db().transaction.bind(db());
      const spy = vi
        .spyOn(db(), "transaction")
        .mockImplementation(async (work, config) => {
          const out = await transaction(work, config);
          order.push("committed");
          return out;
        });
      schedule_mock.mockImplementation(async () => {
        order.push("pushed");
      });

      await deliver(approved_ev());
      spy.mockRestore();

      expect(order).toEqual(["committed", "pushed"]);
    });

    it("is told it settled once, from the capture the approval made", async () => {
      get_order_mock.mockResolvedValue({ id: "ORDER-1", status: "APPROVED" });
      capture_order_mock.mockResolvedValue({
        id: "ORDER-1",
        status: "COMPLETED",
      });
      await deliver(approved_ev());

      await deliver(capture_ev());
      await deliver(approved_ev());
      await deliver(capture_ev());

      expect(capture_order_mock).toHaveBeenCalledOnce();
      expect(await events_of(db(), npo_id)).toEqual([
        expect.objectContaining({ type: "payment.settled" }),
      ]);
      expect((await donation_get(ORDER_ID))!.status).toBe("settled");
    });
  });
});

describe("refunds and reversals", () => {
  const capture_refund_ev = (event_type = "PAYMENT.CAPTURE.REFUNDED") => ({
    id: "WH-REF-1",
    event_type,
    resource: {
      id: "REF-1",
      status: "COMPLETED",
      amount: { value: "100", currency_code: "USD" },
      links: [
        {
          rel: "up",
          method: "GET",
          href: `https://api.sandbox.paypal.com/v2/payments/captures/${CAPTURE_ID}`,
        },
      ],
    },
  });
  const sale_refund_ev = (event_type = "PAYMENT.SALE.REFUNDED") => ({
    id: "WH-REF-2",
    event_type,
    resource: { id: "REF-2", state: "completed", sale_id: SALE_ID },
  });
  const settled_capture = async () => {
    await seed_donation();
    await deliver(capture_ev());
    await seed_dist(ORDER_ID);
  };
  const paypal_capture_is = (status: string) =>
    get_capture_mock.mockResolvedValue({ ...capture_copy(), status });
  /** the one reversal the delivery handed over */
  const reversal = () => {
    expect(reverse_charge_mock).toHaveBeenCalledOnce();
    return reverse_charge_mock.mock.calls[0]![0];
  };
  /** how much of the charge the reversal says is taken back so far */
  const taken_back = () => {
    const { taken, of } = reversal().share;
    return taken / of;
  };

  it.each([
    ["PAYMENT.CAPTURE.REFUNDED", "refund"],
    ["PAYMENT.CAPTURE.REVERSED", "dispute"],
  ])(
    "reverses a donation whose capture %s in full, as a %s",
    async (event_type, source) => {
      await settled_capture();
      paypal_capture_is("REFUNDED");

      const res = await deliver(capture_refund_ev(event_type));

      expect(res.status).toBe(200);
      expect(get_capture_mock).toHaveBeenLastCalledWith(CAPTURE_ID);
      expect(reversal()).toMatchObject({
        donation_id: ORDER_ID,
        rail: "paypal",
        source,
        source_ref: "REF-1",
      });
      expect(taken_back()).toBe(1);
      expect(reversal().notice.ids.join("\n")).toContain(CAPTURE_ID);
    }
  );

  it("sizes a partial refund by its own amount, whatever paypal says is refunded to date", async () => {
    await settled_capture();
    paypal_capture_is("PARTIALLY_REFUNDED");
    const ev = capture_refund_ev();

    const res = await deliver({
      ...ev,
      resource: {
        ...ev.resource,
        amount: { value: "15.00", currency_code: "USD" },
        seller_payable_breakdown: {
          total_refunded_amount: { value: "40.00", currency_code: "USD" },
        },
      },
    });

    expect(res.status).toBe(200);
    expect(reversal().source).toBe("refund");
    expect(taken_back()).toBe(0.15);
  });

  it.each([
    ["PAYMENT.CAPTURE.REFUNDED", "2026-10-02T09:00:00Z"],
    ["PAYMENT.CAPTURE.REVERSED", undefined],
  ])(
    "hands over %s with the refund's time at paypal, a chargeback with none",
    async (event_type, refunded_at) => {
      await settled_capture();
      paypal_capture_is("PARTIALLY_REFUNDED");
      const ev = capture_refund_ev(event_type);

      await deliver({
        ...ev,
        resource: {
          ...ev.resource,
          create_time: "2026-10-02T09:00:00Z",
          amount: { value: "-15.00", currency_code: "USD" },
        },
      });

      expect(reversal().refunded_at).toBe(refunded_at);
    }
  );

  it("hands over a refund naming no amount of its own with what paypal says is refunded to date", async () => {
    await settled_capture();
    paypal_capture_is("PARTIALLY_REFUNDED");
    const ev = capture_refund_ev();
    const { amount: _, ...resource } = ev.resource;

    const res = await deliver({
      ...ev,
      resource: {
        ...resource,
        seller_payable_breakdown: {
          total_refunded_amount: { value: "40.00", currency_code: "USD" },
        },
      },
    });

    expect(res.status).toBe(200);
    expect(reversal().share).toBeNull();
    const { taken, of } = reversal().refunded_to_date;
    expect(taken / of).toBe(0.4);
  });

  it("reverses a chargeback of the whole capture as a dispute, whatever status paypal leaves on it", async () => {
    await settled_capture();
    paypal_capture_is("COMPLETED");

    const res = await deliver(capture_refund_ev("PAYMENT.CAPTURE.REVERSED"));

    expect(res.status).toBe(200);
    expect(reversal().source).toBe("dispute");
    expect(taken_back()).toBe(1);
  });

  it("hands a chargeback of part of the capture over as a dispute's share", async () => {
    await settled_capture();
    paypal_capture_is("COMPLETED");
    const ev = capture_refund_ev("PAYMENT.CAPTURE.REVERSED");
    ev.resource.amount.value = "-40.00";

    const res = await deliver(ev);

    expect(res.status).toBe(200);
    expect(reversal().source).toBe("dispute");
    expect(taken_back()).toBe(0.4);
    expect(reversal().notice.amount).toBe("$40.00");
  });

  it("hands over a chargeback after a partial refund by its own part, without the order", async () => {
    await settled_capture();
    get_capture_mock.mockResolvedValue({
      ...capture_copy(),
      status: "PARTIALLY_REFUNDED",
      supplementary_data: { related_ids: { order_id: "ORDER-1" } },
    });
    get_order_mock.mockClear();
    const ev = capture_refund_ev("PAYMENT.CAPTURE.REVERSED");
    ev.resource.amount.value = "-60.00";

    const res = await deliver(ev);

    expect(res.status).toBe(200);
    expect(get_order_mock).not.toHaveBeenCalled();
    expect(reversal().source).toBe("dispute");
    expect(taken_back()).toBe(0.6);
  });

  it("reverses a chargeback that alone takes the whole capture, without the order", async () => {
    await settled_capture();
    get_capture_mock.mockResolvedValue({
      ...capture_copy(),
      supplementary_data: { related_ids: { order_id: "ORDER-1" } },
    });
    get_order_mock.mockClear();
    const ev = capture_refund_ev("PAYMENT.CAPTURE.REVERSED");
    ev.resource.amount.value = "-100.00";

    const res = await deliver(ev);

    expect(res.status).toBe(200);
    expect(get_order_mock).not.toHaveBeenCalled();
    expect(reversal().source).toBe("dispute");
    expect(taken_back()).toBe(1);
  });

  it("reverses a chargeback of a capture paypal already reads refunded, without the order", async () => {
    await settled_capture();
    get_capture_mock.mockResolvedValue({
      ...capture_copy(),
      status: "REFUNDED",
      supplementary_data: { related_ids: { order_id: "ORDER-1" } },
    });
    get_order_mock.mockRejectedValue(new Error("paypal 503"));
    get_order_mock.mockClear();

    const res = await deliver(capture_refund_ev("PAYMENT.CAPTURE.REVERSED"));

    expect(res.status).toBe(200);
    expect(get_order_mock).not.toHaveBeenCalled();
    expect(reversal().source).toBe("dispute");
    expect(taken_back()).toBe(1);
  });

  it("reverses a sale paypal reports reversed as the sale itself", async () => {
    await seed_donation({ frequency: "monthly" });
    await deliver(sale_ev());
    await seed_dist(ORDER_ID);
    get_sale_mock.mockResolvedValue({ ...sale_copy(), state: "reversed" });

    const res = await deliver({
      id: "WH-REV-3",
      event_type: "PAYMENT.SALE.REVERSED",
      resource_type: "sale",
      resource: { id: SALE_ID, state: "reversed" },
    });

    expect(res.status).toBe(200);
    expect(get_sale_mock).toHaveBeenLastCalledWith(SALE_ID);
    expect(reversal().source).toBe("dispute");
    expect(taken_back()).toBe(1);
  });

  it("hands a sale chargeback of part of the charge over by its own part", async () => {
    await seed_donation({ frequency: "monthly" });
    await deliver(sale_ev());
    await seed_dist(ORDER_ID);
    get_sale_mock.mockResolvedValue({
      ...sale_copy(),
      state: "partially_refunded",
    });

    const res = await deliver({
      id: "WH-REV-4",
      event_type: "PAYMENT.SALE.REVERSED",
      resource: {
        id: "REV-4",
        sale_id: SALE_ID,
        amount: { total: "-60.00", currency: "USD" },
      },
    });

    expect(res.status).toBe(200);
    expect(reversal().source).toBe("dispute");
    expect(taken_back()).toBe(0.6);
    expect(reversal().notice.ids.join("\n")).toContain(SALE_ID);
  });

  it("asks for redelivery when some dists failed to reverse", async () => {
    await settled_capture();
    paypal_capture_is("REFUNDED");
    reverse_charge_mock.mockResolvedValue({
      status: "failed",
      reason: "incomplete",
      dists: 1,
      applied: 0,
      failures: ["dist x: db timeout"],
    });

    const res = await deliver(capture_refund_ev());

    expect(res.ok).toBe(false);
  });

  // paypal names no unsent refunds, so no later event would lift a hold
  it("reports and acknowledges a reversal the entry holds", async () => {
    await settled_capture();
    paypal_capture_is("REFUNDED");
    reverse_charge_mock.mockResolvedValue({ status: "held" });
    report_error_mock.mockClear();

    const res = await deliver(capture_refund_ev());

    expect(res.status).toBe(200);
    expect(report_error_mock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: expect.stringContaining("held") }),
      expect.objectContaining({ event_id: "WH-REF-1", donation_id: ORDER_ID })
    );
  });

  it("reports and acknowledges a refund of a charge no donation here owns", async () => {
    get_capture_mock.mockResolvedValue({
      ...capture_copy(),
      status: "REFUNDED",
      custom_id: "not-ours",
    });

    const res = await deliver(capture_refund_ev());

    expect(res.status).toBe(200);
    expect(report_error_mock).toHaveBeenCalledOnce();
    expect(reverse_charge_mock).not.toHaveBeenCalled();
  });

  it("reverses a subscription charge paypal refunded in full", async () => {
    await seed_donation({ frequency: "monthly" });
    await deliver(sale_ev());
    await seed_dist(ORDER_ID);
    get_sale_mock.mockResolvedValue({ ...sale_copy(), state: "refunded" });

    const ev = sale_refund_ev();
    const res = await deliver({
      ...ev,
      resource: { ...ev.resource, create_time: "2026-10-02T09:00:00Z" },
    });

    expect(res.status).toBe(200);
    expect(get_sale_mock).toHaveBeenLastCalledWith(SALE_ID);
    expect(reversal()).toMatchObject({
      donation_id: ORDER_ID,
      source: "refund",
      refunded_at: "2026-10-02T09:00:00Z",
    });
    expect(taken_back()).toBe(1);
  });

  it("acknowledges a refund on a donation already reversed", async () => {
    await settled_capture();
    await donation_update(db() as any, ORDER_ID, { status: "refunded" });
    paypal_capture_is("REFUNDED");
    reverse_charge_mock.mockResolvedValue({
      status: "already_reversed",
      donation_status: "refunded",
    });

    const res = await deliver(capture_refund_ev());

    expect(res.status).toBe(200);
    expect(reversal()).toMatchObject({
      donation_id: ORDER_ID,
      source: "refund",
    });
    expect(report_error_mock).not.toHaveBeenCalled();
    expect(
      enqueue_mock.mock.calls.flat().filter((m: any) => m.id === "fiat-notice")
    ).toEqual([]);
  });

  it("reports a refund that lands before its capture settles as degraded", async () => {
    await seed_donation();
    paypal_capture_is("REFUNDED");

    const res = await deliver(capture_refund_ev());

    expect(res.status).toBe(503);
    expect(report_error_mock).not.toHaveBeenCalled();
    expect(report_degraded_mock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: expect.stringContaining("not settled yet"),
      }),
      expect.objectContaining({ sttl_id: CAPTURE_ID })
    );
  });

  it("asks for redelivery of a refund whose capture has not settled here yet", async () => {
    await seed_donation();
    paypal_capture_is("REFUNDED");

    const res = await deliver(capture_refund_ev());

    expect(res.ok).toBe(false);
    expect(reverse_charge_mock).not.toHaveBeenCalled();
  });

  describe("sized on the real entry, the gift's $90 grant and $3.20 card fee paid out", () => {
    /** paypal's refund of the capture, with `total` refunded off it to date */
    const refund_ev = (id: string, value: string, total: string) => {
      const ev = capture_refund_ev();
      ev.id = `WH-${id}`;
      return {
        ...ev,
        resource: {
          ...ev.resource,
          id,
          amount: { value, currency_code: "USD" },
          seller_payable_breakdown: {
            total_refunded_amount: { value: total, currency_code: "USD" },
          },
        },
      };
    };
    const grant_paid = async (charge: "capture" | "sale" = "capture") => {
      if (charge === "capture") {
        await seed_donation();
        await deliver(capture_ev());
      } else {
        await seed_donation({ frequency: "monthly" });
        await deliver(sale_ev());
      }
      await db()
        .insert(dists)
        .values({
          id: `dist-${ORDER_ID}`,
          donation_id: ORDER_ID,
          status: "settled",
          date_created: "2026-01-02T00:00:00.000Z",
          to_id: npo_id,
          to_name: "PP Test NPO",
          amount: 100,
          amount_usd: 100,
          amount_denom: "USD",
          net: 90,
          fee_base: 4.3,
          fee_fsa: 2.5,
          fee_processing: 3.2,
          alloc: { liq: 0, lock: 0, cash: 100 },
        });
      await db()
        .insert(payouts)
        .values({
          id: `payout-${ORDER_ID}`,
          source_id: `dist-${ORDER_ID}`,
          npo_id,
          source: "donation",
          date: "2026-01-02T00:00:00.000Z",
          amount: 90,
          type: "settled",
          settled_date: "2026-01-03T00:00:00.000Z",
        });
    };
    const owed_rows = () => owed_for_donation(ORDER_ID);

    beforeEach(() => {
      reverse_charge_mock.mockImplementation(real_reverse_charge);
    });

    it("records $40 of $100 as the npo's share of what it received plus its card fee, reversing nothing", async () => {
      await grant_paid();
      paypal_capture_is("PARTIALLY_REFUNDED");

      const res = await deliver(refund_ev("REF-40", "40.00", "40.00"));

      expect(res.status).toBe(200);
      expect(await owed_rows()).toEqual([
        expect.objectContaining({
          npo_id,
          source: "refund",
          source_ref: "REF-40",
          received_usd: 36,
          fee_processing_usd: 1.28,
          outstanding_usd: 37.28,
        }),
      ]);
      expect((await donation_get(ORDER_ID))?.status).toBe("settled");
    });

    it("reverses the gift on the $60 that completes the charge, the row grown to the full figure", async () => {
      await grant_paid();
      paypal_capture_is("PARTIALLY_REFUNDED");
      await deliver(refund_ev("REF-40", "40.00", "40.00"));
      paypal_capture_is("REFUNDED");

      const res = await deliver(refund_ev("REF-60", "60.00", "100.00"));

      expect(res.status).toBe(200);
      expect(await owed_rows()).toEqual([
        expect.objectContaining({
          source_ref: "REF-40",
          received_usd: 90,
          fee_processing_usd: 3.2,
          outstanding_usd: 93.2,
        }),
      ]);
      expect((await donation_get(ORDER_ID))?.status).toBe("refunded_loss");
    });

    it.each(["capture", "sale"] as const)(
      "tells a partner site the $60 that completes a %s, not the whole gift again",
      async (charge) => {
        await grant_paid(charge);
        await seed_partner(db(), { npo_id, donation_id: ORDER_ID });
        const refund = (id: string, value: string, total: string) =>
          charge === "capture"
            ? refund_ev(id, value, total)
            : {
                ...sale_refund_ev(),
                id: `WH-${id}`,
                resource: {
                  ...sale_refund_ev().resource,
                  id,
                  amount: { total: value, currency: "USD" },
                },
              };
        const charge_is = (whole: boolean) => {
          paypal_capture_is(whole ? "REFUNDED" : "PARTIALLY_REFUNDED");
          get_sale_mock.mockResolvedValue({
            ...sale_copy(),
            state: whole ? "refunded" : "partially_refunded",
          });
        };

        charge_is(false);
        await deliver(refund("REF-40", "40.00", "40.00"));
        charge_is(true);
        await deliver(refund("REF-60", "60.00", "100.00"));

        const events = await events_of(db(), npo_id);
        expect(events.map((e) => [e.type, e.data.amount])).toEqual([
          [
            "payment.refunded",
            {
              gift: 3600,
              gift_fee_cover: 200,
              contribution: 160,
              contribution_fee_cover: 40,
            },
          ],
          [
            "payment.refunded",
            {
              gift: 5400,
              gift_fee_cover: 300,
              contribution: 240,
              contribution_fee_cover: 60,
            },
          ],
        ]);
      }
    );

    it("records a redelivered partial refund once, its notice under one key", async () => {
      await grant_paid();
      paypal_capture_is("PARTIALLY_REFUNDED");
      await deliver(refund_ev("REF-40", "40.00", "40.00"));
      const first = dedupes(-1);

      const res = await deliver(refund_ev("REF-40", "40.00", "40.00"));

      expect(res.status).toBe(200);
      expect(await owed_rows()).toEqual([
        expect.objectContaining({
          source_ref: "REF-40",
          outstanding_usd: 37.28,
        }),
      ]);
      expect((await donation_get(ORDER_ID))?.status).toBe("settled");
      expect(dedupes(-1)).toEqual(first);
    });

    const chargeback_ev = (value: string) => {
      const ev = capture_refund_ev("PAYMENT.CAPTURE.REVERSED");
      ev.resource.amount.value = value;
      return ev;
    };
    const taken = async () =>
      taken_of(await takes_of(db() as unknown as DbOrTx, ORDER_ID));

    it("reverses the gift on a $60 chargeback after a $40 refund, together the whole charge", async () => {
      await grant_paid();
      paypal_capture_is("PARTIALLY_REFUNDED");
      await deliver(refund_ev("REF-40", "40.00", "40.00"));
      const before = await taken();

      const res = await deliver(chargeback_ev("-60.00"));

      expect(res.status).toBe(200);
      expect(before).toBe(0.4);
      expect(await taken()).toBe(1);
      expect((await donation_get(ORDER_ID))?.status).toBe("refunded_loss");
      expect(await owed_rows()).toEqual([
        expect.objectContaining({ received_usd: 90, outstanding_usd: 93.2 }),
      ]);
    });

    it.each([
      ["a chargeback", "PARTIALLY_REFUNDED", "-60.00", 0.6, "settled"],
      [
        "a chargeback of the whole capture",
        "COMPLETED",
        "-100.00",
        1,
        "refunded_loss",
      ],
    ])(
      "takes %s back by its own part",
      async (_, capture_status, value, share, status) => {
        await grant_paid();
        paypal_capture_is(capture_status);

        const res = await deliver(chargeback_ev(value));

        expect(res.status).toBe(200);
        expect(await taken()).toBe(share);
        expect((await donation_get(ORDER_ID))?.status).toBe(status);
      }
    );

    it("records $40 of a $100 v1 sale by the refund's own amount", async () => {
      await grant_paid("sale");
      get_sale_mock.mockResolvedValue({
        ...sale_copy(),
        state: "partially_refunded",
      });

      const res = await deliver({
        ...sale_refund_ev(),
        resource: {
          ...sale_refund_ev().resource,
          amount: { total: "40.00", currency: "USD" },
        },
      });

      expect(res.status).toBe(200);
      expect(await owed_rows()).toEqual([
        expect.objectContaining({
          npo_id,
          source: "refund",
          source_ref: "REF-2",
          outstanding_usd: 37.28,
        }),
      ]);
      expect((await donation_get(ORDER_ID))?.status).toBe("settled");
    });

    it("tells ops a v1 sale refund naming no amount can't be sized, saying why, and records nothing", async () => {
      await grant_paid("sale");
      get_sale_mock.mockResolvedValue({
        ...sale_copy(),
        state: "partially_refunded",
      });
      enqueue_mock.mockClear();

      const res = await deliver(sale_refund_ev());

      expect(res.status).toBe(200);
      const notices = enqueue_mock.mock.calls
        .flat()
        .filter((m: any) => m.id === "fiat-notice");
      expect(notices).toEqual([
        expect.objectContaining({
          payload: expect.objectContaining({
            alert: expect.objectContaining({
              title: expect.stringMatching(/^Reversal not sized · /),
            }),
          }),
        }),
      ]);
      const { alert } = notices[0].payload;
      expect(alert.context.join(" ")).toContain(SALE_ID);
      expect(alert.context.join(" ")).toContain(`donation ${ORDER_ID}`);
      expect(alert.note).toContain("names no amount of its own");
      expect(alert.action.text).toContain("by hand");
      expect(await owed_rows()).toEqual([]);
      expect((await donation_get(ORDER_ID))?.status).toBe("settled");
    });

    it("shows no amount for a sale resource it can't size: its amount is the whole sale", async () => {
      await grant_paid("sale");
      get_sale_mock.mockResolvedValue({
        ...sale_copy(),
        state: "partially_refunded",
      });
      enqueue_mock.mockClear();

      await deliver({
        id: "WH-REV-SALE",
        event_type: "PAYMENT.SALE.REVERSED",
        resource_type: "sale",
        resource: {
          id: SALE_ID,
          amount: { total: "100.00", currency: "USD" },
        },
      });

      const [notice] = enqueue_mock.mock.calls
        .flat()
        .filter((m: any) => m.id === "fiat-notice");
      expect(notice.payload.alert.title).toMatch(/^Reversal not sized · /);
      expect(notice.payload.alert.title).not.toContain("100.00");
    });
  });
});

describe("subscription lifecycle", () => {
  const sub_row = async () =>
    (
      await db()
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.id, SUBS_ID))
    )[0];
  const active_sub = async () => {
    await seed_donation({ frequency: "monthly" });
    await deliver(sale_ev());
    enqueue_mock.mockClear();
  };
  const paypal_sub_is = async (status: string, next_billing?: string) => {
    const { billing_info: _, ...sub } = await get_subscription_mock();
    get_subscription_mock.mockResolvedValue({
      ...sub,
      status,
      ...(next_billing && {
        billing_info: { next_billing_time: next_billing },
      }),
    });
  };
  const lifecycle_ev = (event_type: string) => ({
    id: `WH-${event_type}`,
    event_type,
    resource: { id: SUBS_ID, status: "IGNORED-read-from-paypal" },
  });

  it.each([
    ["BILLING.SUBSCRIPTION.CANCELLED", "CANCELLED"],
    ["BILLING.SUBSCRIPTION.SUSPENDED", "SUSPENDED"],
    ["BILLING.SUBSCRIPTION.EXPIRED", "EXPIRED"],
  ])(
    "marks a subscription inactive on %s, without cancelling it again",
    async (event_type, status) => {
      await active_sub();
      await paypal_sub_is(status);

      const res = await deliver(lifecycle_ev(event_type));

      expect(res.status).toBe(200);
      expect((await sub_row())!.status).toBe("inactive");
      expect(enqueue_mock).not.toHaveBeenCalled();
    }
  );

  // a suspension can still resume, so it records no end reason
  it.each([
    ["BILLING.SUBSCRIPTION.CANCELLED", "CANCELLED", "cancelled"],
    ["BILLING.SUBSCRIPTION.EXPIRED", "EXPIRED", "expired"],
    ["BILLING.SUBSCRIPTION.SUSPENDED", "SUSPENDED", null],
  ])(
    "records why paypal ended a subscription on %s",
    async (event_type, status, reason) => {
      await active_sub();
      await paypal_sub_is(status);

      await deliver(lifecycle_ev(event_type));

      expect((await sub_row())!.status_cancel_reason).toBe(reason);
    }
  );

  it("records paypal's note alongside why it ended a subscription", async () => {
    await active_sub();
    await paypal_sub_is("CANCELLED");
    get_subscription_mock.mockResolvedValue({
      ...(await get_subscription_mock()),
      status_change_note: "Item out of stock",
    });

    await deliver(lifecycle_ev("BILLING.SUBSCRIPTION.CANCELLED"));

    expect((await sub_row())!.status_cancel_reason).toBe(
      "cancelled: Item out of stock"
    );
  });

  it("keeps the donor's reason when paypal reports the cancel they made here", async () => {
    await active_sub();
    await db()
      .update(subscriptions)
      .set({ status: "inactive", status_cancel_reason: "too expensive" })
      .where(eq(subscriptions.id, SUBS_ID));
    await paypal_sub_is("CANCELLED");

    await deliver(lifecycle_ev("BILLING.SUBSCRIPTION.CANCELLED"));

    expect((await sub_row())!.status_cancel_reason).toBe("too expensive");
  });

  it("brings a suspended subscription back when paypal reactivates it", async () => {
    await active_sub();
    await paypal_sub_is("SUSPENDED");
    await deliver(lifecycle_ev("BILLING.SUBSCRIPTION.SUSPENDED"));
    await paypal_sub_is("ACTIVE", "2026-04-01T00:00:00.000Z");

    const res = await deliver(
      lifecycle_ev("BILLING.SUBSCRIPTION.RE-ACTIVATED")
    );

    expect(res.status).toBe(200);
    expect(await sub_row()).toMatchObject({
      status: "active",
      next_billing: "2026-04-01T00:00:00.000Z",
    });
  });

  it("moves next billing on after a failed payment paypal will retry", async () => {
    await active_sub();
    await paypal_sub_is("ACTIVE", "2026-02-06T00:00:00.000Z");

    const res = await deliver(
      lifecycle_ev("BILLING.SUBSCRIPTION.PAYMENT.FAILED")
    );

    expect(res.status).toBe(200);
    expect(await sub_row()).toMatchObject({
      status: "active",
      next_billing: "2026-02-06T00:00:00.000Z",
    });
  });

  it("moves next billing on with every charge", async () => {
    await active_sub();
    await paypal_sub_is("ACTIVE", "2026-03-01T00:00:00.000Z");
    const next = sale_ev();
    next.resource.id = "sale-2";

    const res = await deliver(next);

    expect(res.status).toBe(200);
    expect((await sub_row())!.next_billing).toBe("2026-03-01T00:00:00.000Z");
  });

  it("settles a rebill paypal took before the donor cancelled", async () => {
    await active_sub();
    await paypal_sub_is("CANCELLED");
    const rebill = sale_ev();
    rebill.resource.id = "sale-2";
    get_sale_mock.mockResolvedValue({ ...sale_copy(), id: "sale-2" });

    const res = await deliver(rebill);

    expect(res.status).toBe(200);
    expect(report_error_mock).not.toHaveBeenCalled();
    expect(await settlements()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sttl_id: "sale-2", net: 96.5, fee: 3.5 }),
      ])
    );
    expect(await sub_row()).toMatchObject({
      next_billing: "2026-02-01T00:00:00.000Z",
    });
  });

  // some subscriptions bill their order's total in whole units, without the cents
  it.each([
    {
      currency: "USD",
      upusd: 1,
      order: { base: 20, tip: 3.6, fee_allowance: 0 },
      sale: {
        transaction_fee: { value: "0.81" },
        amount: { total: "23.00", currency: "USD" },
      },
      charged: { base: 19.49, tip: 3.51, fee_allowance: 0 },
    },
    // no smaller unit than the yen; paypal converts the sale to usd
    {
      currency: "JPY",
      upusd: 150,
      order: { base: 1000, tip: 0, fee_allowance: 36.6 },
      sale: {
        transaction_fee: { value: "74" },
        amount: { total: "1036", currency: "JPY" },
        receivable_amount: { value: "6.41", currency: "USD" },
        exchange_rate: "0.0066666667",
      },
      charged: { base: 999, tip: 0, fee_allowance: 37 },
    },
  ])(
    "records a $currency rebill at what paypal charged, and queues its receipt for that",
    async ({ currency, upusd, order, sale, charged }) => {
      await active_sub();
      await db()
        .update(donations)
        .set({
          currency,
          upusd,
          amount_base: order.base,
          amount_tip: order.tip,
          amount_fee_allowance: order.fee_allowance,
        })
        .where(eq(donations.id, ORDER_ID));
      const rebill = sale_ev();
      rebill.resource.id = "sale-2";
      get_sale_mock.mockResolvedValue({
        ...sale_copy(),
        ...sale,
        id: "sale-2",
      });

      const res = await deliver(rebill);

      expect(res.status).toBe(200);
      const { id } = await res.json();
      const [row] = await db()
        .select()
        .from(donations)
        .where(eq(donations.id, id));
      expect(row).toMatchObject({
        amount_base: charged.base,
        amount_tip: charged.tip,
        amount_fee_allowance: charged.fee_allowance,
      });
      const receipt = enqueue_mock.mock.calls
        .flat()
        .find((m: any) => m.id === "don-sttl-receipt") as any;
      expect(receipt.payload.amount).toEqual(charged);
    }
  );

  it("copies campaign_id from the prior donation, not the subscription", async () => {
    const ON_GIFT = "11111111-1111-4111-8111-111111111111";
    const ON_SUB = "22222222-2222-4222-8222-222222222222";
    await db().insert(user).values({
      id: "user-pp-rebill",
      name: "Ada Admin",
      email: "ada-pp-rebill@test.com",
      emailVerified: false,
      createdAt: new Date(),
      updatedAt: new Date(),
      first_name: "Ada",
      last_name: "Admin",
    });
    await db()
      .insert(campaigns)
      .values([
        {
          id: ON_GIFT,
          owner_npo_id: npo_id,
          creator_id: "user-pp-rebill",
          name: "Gift",
          slug: "gift",
          description_pt: "[]",
        },
        {
          id: ON_SUB,
          owner_npo_id: npo_id,
          creator_id: "user-pp-rebill",
          name: "Sub",
          slug: "sub",
          description_pt: "[]",
        },
      ]);
    await db()
      .insert(campaign_members)
      .values([
        { campaign_id: ON_GIFT, npo_id },
        { campaign_id: ON_SUB, npo_id },
      ]);
    await seed_donation({ frequency: "monthly", campaign_id: ON_GIFT });
    await deliver(sale_ev());
    await db()
      .update(subscriptions)
      .set({ campaign_id: ON_SUB })
      .where(eq(subscriptions.id, SUBS_ID));
    const rebill = sale_ev();
    rebill.resource.id = "sale-campaign";
    get_sale_mock.mockResolvedValue({ ...sale_copy(), id: "sale-campaign" });

    const res = await deliver(rebill);

    expect(res.status).toBe(200);
    const rows = await db().select().from(donations);
    const clone = rows.find((r) => r.id !== ORDER_ID);
    expect(clone?.campaign_id).toBe(ON_GIFT);
    expect((await sub_row())?.campaign_id).toBe(ON_SUB);
  });

  it("settles a first sale on a subscription that has expired since, recording it inactive", async () => {
    await seed_donation({ frequency: "monthly" });
    await paypal_sub_is("EXPIRED");

    const res = await deliver(sale_ev());

    expect(res.status).toBe(200);
    expect(report_error_mock).not.toHaveBeenCalled();
    expect((await donation_get(ORDER_ID))!.settlement!.id).toBe(SALE_ID);
    expect((await sub_row())!.status).toBe("inactive");
  });

  it("reports a cancellation that lands before the subscription does as degraded", async () => {
    await seed_donation({ frequency: "monthly" });
    await paypal_sub_is("CANCELLED");

    const res = await deliver(lifecycle_ev("BILLING.SUBSCRIPTION.CANCELLED"));

    expect(res.status).toBe(503);
    expect(report_error_mock).not.toHaveBeenCalled();
    expect(report_degraded_mock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: expect.stringContaining("not recorded yet"),
      }),
      expect.objectContaining({ subs_id: SUBS_ID })
    );
  });

  it("asks for redelivery of a cancellation that lands before the subscription does", async () => {
    await seed_donation({ frequency: "monthly" });
    await paypal_sub_is("CANCELLED");

    const res = await deliver(lifecycle_ev("BILLING.SUBSCRIPTION.CANCELLED"));

    expect(res.ok).toBe(false);
  });

  describe("a partner site's recurring gift", () => {
    const seed_rec = () =>
      seed_partner_recurring(db(), {
        npo_id,
        donation_id: ORDER_ID,
        token: SUBS_ID,
      });

    it("each collection is a recurring.charged naming its payment, never a payment.settled", async () => {
      await seed_donation({ frequency: "monthly" });
      const rec_id = await seed_rec();

      await deliver(sale_ev());
      get_sale_mock.mockResolvedValue({ ...sale_copy(), id: "sale-2" });
      await deliver({
        ...sale_ev(),
        id: "WH-SALE-2",
        resource: { id: "sale-2", billing_agreement_id: SUBS_ID },
      });

      const events = await events_of(db(), npo_id);
      expect(events.map((e) => e.type)).toEqual([
        "recurring.charged",
        "recurring.charged",
      ]);
      const [first, second] = events.map((e) => e.data as any);
      expect(first.payment).toMatchObject({
        id: ORDER_ID,
        recurring_id: rec_id,
        occurred_at: "2026-01-02T00:00:00.000Z",
      });
      expect(second.payment.id).not.toBe(ORDER_ID);
      expect(second.recurring).toMatchObject({
        id: rec_id,
        state: "active",
        latest_payment_id: second.payment.id,
      });
    });

    it("a collection in yen takes the rate of its own charge, and is told in yen", async () => {
      await seed_donation({
        frequency: "monthly",
        amount: { base: 9000, tip: 400, fee_allowance: 600 },
      });
      await db()
        .update(donations)
        .set({ currency: "JPY", upusd: 161.87489999 })
        .where(eq(donations.id, ORDER_ID));
      await seed_rec();
      await db().update(partner_payments).set({ currency: "JPY" });
      await db()
        .insert(currency_rates)
        .values({ base_currency: "USD", rates: { USD: 1, JPY: 150 } });
      onTestFinished(async () => {
        await db().delete(currency_rates);
      });
      const yen = {
        transaction_fee: { value: "490" },
        amount: { total: "10000", currency: "JPY" },
        receivable_amount: { value: "63.40", currency: "USD" },
        exchange_rate: "0.0066666667",
      };
      get_sale_mock.mockResolvedValue({ ...sale_copy(), ...yen });
      await deliver(sale_ev());
      get_sale_mock.mockResolvedValue({
        ...sale_copy(),
        ...yen,
        id: "sale-2",
      });
      await deliver({
        ...sale_ev(),
        id: "WH-SALE-2",
        resource: { id: "sale-2", billing_agreement_id: SUBS_ID },
      });

      const [first, second] = (await events_of(db(), npo_id)).map(
        (e) => e.data as any
      );
      const amount = {
        gift: 9000,
        gift_fee_cover: 500,
        contribution: 400,
        contribution_fee_cover: 100,
      };
      expect(first.payment).toMatchObject({
        amount,
        usd_per_unit: "0.00617760999427197",
      });
      expect(second.payment).toMatchObject({
        amount,
        currency: "JPY",
        usd_per_unit: "0.00666666666666667",
        amount_usd: {
          gift: 6000,
          gift_fee_cover: 333,
          contribution: 267,
          contribution_fee_cover: 67,
        },
      });
      // settled at what paypal's own exchange came to
      const charged = (await donation_get(second.payment.id))!;
      expect(charged.upusd).toBe(150);
      expect(charged.settlement).toMatchObject({ net: 63.4, currency: "USD" });
      expect(charged.settlement!.fee).toBeCloseTo(3.2667, 4);
      expect(enqueue_mock.mock.calls.at(-1)![0]).toMatchObject({
        id: "don-sttl-dist",
        payload: {
          id: second.payment.id,
          upusd: 150,
          settlement: { net: 63.4 },
        },
      });
    });

    it("a collection charged more than the plan is told to the site at what was charged", async () => {
      await seed_donation({
        frequency: "monthly",
        amount: { base: 90, tip: 4, fee_allowance: 6 },
      });
      await seed_rec();
      await deliver(sale_ev());
      get_sale_mock.mockResolvedValue({
        ...sale_copy(),
        id: "sale-2",
        amount: { total: "200", currency: "USD" },
      });
      await deliver({
        ...sale_ev(),
        id: "WH-SALE-2",
        resource: { id: "sale-2", billing_agreement_id: SUBS_ID },
      });

      const [, second] = (await events_of(db(), npo_id)).map(
        (e) => e.data as any
      );
      const { amount } = (await donation_get(second.payment.id))!;
      expect(amount.base + amount.tip + amount.fee_allowance).toBe(200);
      expect(second.payment.amount).toEqual({
        gift: 18_000,
        gift_fee_cover: 1_000,
        contribution: 800,
        contribution_fee_cover: 200,
      });
      // the gift itself still states its plan
      expect(second.recurring.amount).toEqual({
        gift: 9_000,
        gift_fee_cover: 500,
        contribution: 400,
        contribution_fee_cover: 100,
      });
    });

    it("a sale whose recurring.charged write is lost keeps its settle, answers an error, and the redelivery writes the event once", async () => {
      await seed_donation({ frequency: "monthly" });
      const rec_id = await seed_rec();

      const failed = await with_events_broken(db(), () => deliver(sale_ev()));
      expect(failed.status).toBe(500);
      expect(await failed.text()).toBe(
        `recurring.charged for sale ${SALE_ID} was not written`
      );
      expect((await donation_get(ORDER_ID))!.settlement!.id).toBe(SALE_ID);
      expect(await events_of(db(), npo_id)).toEqual([]);
      // the gift's state commits with the settle, lost event or not
      const settled_gift = {
        state: "active",
        latest_payment_id: ORDER_ID,
        failed_attempt: null,
        next_charge_at: "2026-02-01T00:00:00.000Z",
      };
      const rec_row = async () =>
        (await db().select().from(partner_recurring))[0]!;
      const payments = () =>
        db()
          .select()
          .from(partner_payments)
          .where(eq(partner_payments.donation_id, ORDER_ID));
      expect(await rec_row()).toMatchObject(settled_gift);
      const [settled_payment] = await payments();
      expect(settled_payment).toMatchObject({ recurring_id: rec_id });

      expect((await deliver(sale_ev())).status).toBe(200);
      expect((await deliver(sale_ev())).status).toBe(200);

      expect(await rec_row()).toMatchObject(settled_gift);
      expect(await payments()).toEqual([settled_payment]);
      const events = await events_of(db(), npo_id);
      expect(events.map((e) => e.type)).toEqual(["recurring.charged"]);
      expect(events[0]!.data).toMatchObject({
        recurring: {
          id: rec_id,
          state: "active",
          latest_payment_id: ORDER_ID,
          next_charge_at: "2026-02-01T00:00:00.000Z",
        },
        payment: { id: ORDER_ID, recurring_id: rec_id, status: "succeeded" },
      });
    });

    it("a redelivery whose subscription lookup paypal refuses still writes the lost recurring.charged, once", async () => {
      await seed_donation({ frequency: "monthly" });
      await seed_rec();
      await with_events_broken(db(), () => deliver(sale_ev()));
      get_subscription_mock.mockRejectedValue(
        new PayPalApiError(
          "get subscription",
          404,
          '{"name":"RESOURCE_NOT_FOUND"}'
        )
      );

      expect((await deliver(sale_ev())).status).toBe(200);
      expect((await deliver(sale_ev())).status).toBe(200);

      const events = await events_of(db(), npo_id);
      expect(events.map((e) => e.type)).toEqual(["recurring.charged"]);
      expect(events[0]!.data).toMatchObject({
        payment: { id: ORDER_ID, status: "succeeded" },
      });
    });

    it("a sale paypal resends after its recurring.charged was pruned writes no second one", async () => {
      await seed_donation({ frequency: "monthly" });
      await seed_rec();
      await deliver(sale_ev());
      expect(await events_of(db(), npo_id)).toHaveLength(1);
      // what the retention sweep leaves of a collection 100 days on
      await db().execute(
        sql`update partner_payments set created_at = now() - interval '100 days'`
      );
      await db().execute(sql`delete from partner_events`);

      expect((await deliver(sale_ev())).status).toBe(200);

      expect(await events_of(db(), npo_id)).toEqual([]);
    });

    it("a gift write that fails inside the settle answers an error and leaves the donation unsettled", async () => {
      await seed_donation({ frequency: "monthly" });
      await seed_rec();
      await db().execute(sql`
        create function no_gift_write() returns trigger language plpgsql as
        $$ begin raise exception 'gift write down'; end $$`);
      await db().execute(sql`
        create trigger no_gift_write before update on partner_recurring
        for each row execute function no_gift_write()`);
      let res: Response;
      try {
        res = await deliver(sale_ev());
      } finally {
        await db().execute(
          sql`drop trigger no_gift_write on partner_recurring`
        );
        await db().execute(sql`drop function no_gift_write`);
      }

      expect(res.ok).toBe(false);
      expect((await donation_get(ORDER_ID))!.settlement?.id).toBeUndefined();
      expect(await events_of(db(), npo_id)).toEqual([]);

      // the trigger gone, the redelivery settles it
      expect((await deliver(sale_ev())).status).toBe(200);
      expect((await donation_get(ORDER_ID))!.settlement!.id).toBe(SALE_ID);
    });

    it("a redelivered older sale leaves the failure of a later collection held", async () => {
      await seed_donation({ frequency: "monthly" });
      await seed_rec();
      await deliver(sale_ev());
      const failure = {
        attempt_key: "later",
        attempt_count: 1,
        next_retry_at: null,
        failed_at: "2026-03-02T00:00:00.000Z",
        amount: {
          gift: 100,
          gift_fee_cover: 0,
          contribution: 0,
          contribution_fee_cover: 0,
        },
        currency: "USD",
      };
      await db().update(partner_recurring).set({ failed_attempt: failure });

      await deliver(sale_ev());

      const [rec] = await db().select().from(partner_recurring);
      expect(rec!.failed_attempt).toEqual(failure);
    });

    describe("its first charge settling after the site ended it", () => {
      const ended_rec = async () => {
        await seed_donation({ frequency: "monthly" });
        await seed_rec();
        await db()
          .update(partner_recurring)
          .set({ state: "ended", ended_at: "2026-01-01T00:00:00.000Z" });
      };

      it("alerts staff to refund it, naming the payment", async () => {
        await ended_rec();

        const res = await deliver(sale_ev());

        expect(res.status).toBe(200);
        expect(send_alert_mock).toHaveBeenCalledOnce();
        const alert = send_alert_mock.mock.calls[0]![0];
        expect(alert).toMatchObject({ type: "ERROR" });
        for (const id of [SALE_ID, SUBS_ID, ORDER_ID, "PP Test NPO"]) {
          expect(`${alert.title}\n${alert.body}`).toContain(id);
        }
      });

      it("alerts once for the sale, however often paypal delivers it", async () => {
        await ended_rec();

        await Promise.all([deliver(sale_ev()), deliver(sale_ev())]);
        const redelivered = await deliver(sale_ev());

        expect(redelivered.status).toBe(200);
        expect(send_alert_mock).toHaveBeenCalledOnce();
      });

      it("alerts even when the queue fails, and not again on the redelivery", async () => {
        await ended_rec();
        enqueue_mock.mockRejectedValueOnce(new Error("qstash down"));

        const failed = await deliver(sale_ev());
        const redelivered = await deliver(sale_ev());

        expect(failed.status).toBe(500);
        expect(redelivered.status).toBe(200);
        expect(send_alert_mock).toHaveBeenCalledOnce();
      });

      it("leaves the site's events as they were", async () => {
        await ended_rec();

        await deliver(sale_ev());

        const events = await events_of(db(), npo_id);
        expect(events.map((e) => e.type)).toEqual(["recurring.charged"]);
      });

      it("answers 200 and reports it degraded when the alert can't be sent", async () => {
        await ended_rec();
        send_alert_mock.mockRejectedValueOnce(new Error("slack down"));

        const res = await deliver(sale_ev());

        expect(res.status).toBe(200);
        expect(report_degraded_mock).toHaveBeenCalledOnce();
        expect((await donation_get(ORDER_ID))!.settlement!.id).toBe(SALE_ID);
      });

      it("a live gift's first charge alerts nobody", async () => {
        await seed_donation({ frequency: "monthly" });
        await seed_rec();

        await deliver(sale_ev());

        expect(send_alert_mock).not.toHaveBeenCalled();
      });

      it("a gift the site ended after its first charge was made alerts nobody", async () => {
        await seed_donation({ frequency: "monthly" });
        await seed_rec();
        await db()
          .update(partner_recurring)
          .set({ state: "ended", ended_at: "2026-01-03T00:00:00.000Z" });

        await deliver(sale_ev());

        expect(send_alert_mock).not.toHaveBeenCalled();
      });
    });

    it("a first charge on a subscription no partner site asked for alerts nobody", async () => {
      await seed_donation({ frequency: "monthly" });

      const res = await deliver(sale_ev());

      expect(res.status).toBe(200);
      expect(send_alert_mock).not.toHaveBeenCalled();
    });

    it("a cancel at paypal writes recurring.ended once", async () => {
      await active_sub();
      const rec_id = await seed_rec();
      await paypal_sub_is("CANCELLED");

      await deliver(lifecycle_ev("BILLING.SUBSCRIPTION.CANCELLED"));
      await deliver(lifecycle_ev("BILLING.SUBSCRIPTION.CANCELLED"));

      const events = await events_of(db(), npo_id);
      expect(events.map((e) => e.type)).toEqual(["recurring.ended"]);
      expect(events[0]!.data).toMatchObject({
        id: rec_id,
        state: "ended",
        ended_at: expect.any(String),
        reason: "processor_ended",
      });
    });

    it("a cancel the donor made on our dashboard reaches the site as donor_cancelled, without their words", async () => {
      await active_sub();
      await seed_rec();
      await db().update(subscriptions).set({
        status_cancel_reason: "too expensive",
        cancel_requested_at: "2026-01-02T00:00:00.000Z",
      });
      get_subscription_mock.mockResolvedValue({
        ...(await get_subscription_mock()),
        status: "CANCELLED",
        status_change_note: "too expensive",
      });

      await deliver(lifecycle_ev("BILLING.SUBSCRIPTION.CANCELLED"));

      const [ended] = await events_of(db(), npo_id);
      expect(ended!.data).toMatchObject({ reason: "donor_cancelled" });
      expect(JSON.stringify(ended!.data)).not.toContain("too expensive");
    });

    const suspended = async () => ({
      ...(await get_subscription_mock()),
      status: "SUSPENDED",
      billing_info: { failed_payments_count: 3 },
    });

    it("a suspension for failed payments ends it lapsed and cancels it at paypal, retried until paypal confirms", async () => {
      await active_sub();
      await seed_rec();
      get_subscription_mock.mockResolvedValue(await suspended());
      cancel_subscription_mock.mockRejectedValueOnce(new Error("paypal down"));

      await deliver(lifecycle_ev("BILLING.SUBSCRIPTION.SUSPENDED"));

      const [ended] = await events_of(db(), npo_id);
      expect(ended).toMatchObject({
        type: "recurring.ended",
        data: {
          state: "lapsed",
          reason: "payment_failed",
          next_charge_at: null,
        },
      });
      expect(await held_stop()).toMatchObject({
        stop_kind: "paypal_subscription",
        stop_id: SUBS_ID,
        stop_confirmed_at: null,
      });
      // the cron's first try fails; its next one lands
      await retry_stops(db() as never);
      expect((await held_stop()).stop_confirmed_at).toBeNull();
      expect(await retry_stops(db() as never)).toBe(1);
      expect(cancel_subscription_mock).toHaveBeenCalledTimes(2);
      expect(cancel_subscription_mock.mock.calls[1]![0]).toBe(SUBS_ID);
    });

    it("a lapsed gift paypal reactivates is cancelled there again", async () => {
      await active_sub();
      await seed_rec();
      get_subscription_mock.mockResolvedValue(await suspended());
      await deliver(lifecycle_ev("BILLING.SUBSCRIPTION.SUSPENDED"));
      await retry_stops(db() as never);
      cancel_subscription_mock.mockClear();
      get_subscription_mock.mockResolvedValue({
        ...(await suspended()),
        status: "ACTIVE",
        billing_info: { failed_payments_count: 0 },
      });

      await deliver(lifecycle_ev("BILLING.SUBSCRIPTION.RE-ACTIVATED"));

      expect(cancel_subscription_mock).toHaveBeenCalledOnce();
      expect(cancel_subscription_mock.mock.calls[0]![0]).toBe(SUBS_ID);
      const events = await events_of(db(), npo_id);
      expect(events.map((e) => e.type)).toEqual(["recurring.ended"]);
      expect(events[0]!.data).toMatchObject({ state: "lapsed" });
    });

    const failing_sub = async (failed: {
      count: number;
      failed_at: string;
      last_paid?: string;
    }) =>
      get_subscription_mock.mockResolvedValue({
        ...(await get_subscription_mock()),
        status: "ACTIVE",
        billing_info: {
          failed_payments_count: failed.count,
          ...(failed.last_paid && { last_payment: { time: failed.last_paid } }),
          last_failed_payment: {
            time: failed.failed_at,
            next_payment_retry_time: "2026-02-06T00:00:00.000Z",
            reason_code: "PAYMENT_DENIED",
          },
        },
      });

    it("each failed attempt in a cycle is its own recurring.failed, even when paypal's count stands still", async () => {
      await active_sub();
      await seed_rec();
      const paid = "2026-01-01T00:00:00.000Z";

      await failing_sub({
        count: 1,
        failed_at: "2026-02-01T00:00:00.000Z",
        last_paid: paid,
      });
      await deliver(lifecycle_ev("BILLING.SUBSCRIPTION.PAYMENT.FAILED"));
      await failing_sub({
        count: 1,
        failed_at: "2026-02-06T00:00:00.000Z",
        last_paid: paid,
      });
      await deliver({
        ...lifecycle_ev("BILLING.SUBSCRIPTION.PAYMENT.FAILED"),
        id: "WH-FAILED-2",
      });
      // a redelivery of the second
      await deliver(lifecycle_ev("BILLING.SUBSCRIPTION.PAYMENT.FAILED"));

      const events = await events_of(db(), npo_id);
      expect(events.map((e) => e.type)).toEqual([
        "recurring.failed",
        "recurring.failed",
      ]);
    });

    it("paypal returns the last failed payment only when asked, so the failure read asks for it", async () => {
      await active_sub();
      await seed_rec();
      await failing_sub({
        count: 1,
        failed_at: "2026-02-01T00:00:00.000Z",
        last_paid: "2026-01-01T00:00:00.000Z",
      });
      const full = await get_subscription_mock();
      const { last_failed_payment: _, ...by_default } = full.billing_info;
      get_subscription_mock.mockImplementation(
        async (_id: string, opts?: { fields?: string[] }) =>
          opts?.fields?.includes("last_failed_payment")
            ? full
            : { ...full, billing_info: by_default }
      );

      await deliver(lifecycle_ev("BILLING.SUBSCRIPTION.PAYMENT.FAILED"));

      const events = await events_of(db(), npo_id);
      expect(events).toEqual([
        expect.objectContaining({
          type: "recurring.failed",
          data: expect.objectContaining({ reason: "PAYMENT_DENIED" }),
        }),
      ]);
    });

    it("a failure event whose subscription carries no last failed payment tells the site nothing", async () => {
      await active_sub();
      await seed_rec();
      await failing_sub({
        count: 1,
        failed_at: "2026-02-01T00:00:00.000Z",
        last_paid: "2026-01-01T00:00:00.000Z",
      });
      const full = await get_subscription_mock();
      const { last_failed_payment: _, ...billing_info } = full.billing_info;
      get_subscription_mock.mockResolvedValue({ ...full, billing_info });

      const res = await deliver(
        lifecycle_ev("BILLING.SUBSCRIPTION.PAYMENT.FAILED")
      );

      expect(res.status).toBe(200);
      expect(await events_of(db(), npo_id)).toEqual([]);
      const [rec] = await db().select().from(partner_recurring);
      expect(rec!.failed_attempt).toBeNull();
    });

    it("a failure read after a later payment cleared it tells the site nothing", async () => {
      await active_sub();
      await seed_rec();
      await failing_sub({
        count: 0,
        failed_at: "2026-02-01T00:00:00.000Z",
        last_paid: "2026-02-06T00:00:00.000Z",
      });

      await deliver(lifecycle_ev("BILLING.SUBSCRIPTION.PAYMENT.FAILED"));

      expect(await events_of(db(), npo_id)).toEqual([]);
      const [rec] = await db().select().from(partner_recurring);
      expect(rec!.failed_attempt).toBeNull();
    });

    describe("approved, its first charge never settled", () => {
      const approved_rec = async () => {
        await seed_donation({ frequency: "monthly" });
        const rec_id = await seed_rec();
        await deliver({
          id: "WH-ACTIVATED",
          event_type: "BILLING.SUBSCRIPTION.ACTIVATED",
          resource: await get_subscription_mock(),
        });
        return rec_id;
      };

      it("a failed first charge writes recurring.failed", async () => {
        const rec_id = await approved_rec();
        get_subscription_mock.mockResolvedValue({
          ...(await get_subscription_mock()),
          billing_info: {
            failed_payments_count: 1,
            last_failed_payment: {
              time: "2026-01-01T00:05:00.000Z",
              next_payment_retry_time: "2026-01-06T00:05:00.000Z",
              reason_code: "PAYER_ACCOUNT_LOCKED_OR_CLOSED",
            },
          },
        });

        await deliver(lifecycle_ev("BILLING.SUBSCRIPTION.PAYMENT.FAILED"));

        const events = await events_of(db(), npo_id);
        expect(events).toEqual([
          expect.objectContaining({
            type: "recurring.failed",
            data: expect.objectContaining({
              id: rec_id,
              reason: "PAYER_ACCOUNT_LOCKED_OR_CLOSED",
            }),
          }),
        ]);
      });

      it("a cancel at paypal writes recurring.ended", async () => {
        const rec_id = await approved_rec();
        await paypal_sub_is("CANCELLED");

        await deliver(lifecycle_ev("BILLING.SUBSCRIPTION.CANCELLED"));

        const events = await events_of(db(), npo_id);
        expect(events).toEqual([
          expect.objectContaining({
            type: "recurring.ended",
            data: expect.objectContaining({ id: rec_id, state: "ended" }),
          }),
        ]);
      });
    });
  });
});

describe("BILLING.SUBSCRIPTION.ACTIVATED", () => {
  const activated_ev = (resource: Record<string, unknown> = {}) => ({
    id: "WH-ACTIVATED",
    event_type: "BILLING.SUBSCRIPTION.ACTIVATED",
    resource: {
      id: SUBS_ID,
      plan_id: "P-1",
      custom_id: ORDER_ID,
      status: "ACTIVE",
      create_time: "2026-01-01T00:00:00.000Z",
      update_time: "2026-01-01T00:00:00.000Z",
      subscriber: {
        email_address: "subscriber@test.com",
        name: { given_name: "Sub", surname: "Scriber" },
      },
      billing_info: { next_billing_time: "2026-02-01T00:00:00.000Z" },
      ...resource,
    },
  });
  const sub_rows = () => db().select().from(subscriptions);

  it("creates the subscription row and writes the subscriber onto the placeholder donation", async () => {
    await seed_donation({
      frequency: "monthly",
      currency: "EUR",
      upusd: 0.8,
      amount: { base: 20, tip: 3, fee_allowance: 1.52 },
      from_email: PLACEHOLDER_EMAIL,
    });

    const res = await deliver(activated_ev());

    expect(res.status).toBe(200);
    expect(await res.text()).toBe(`created subscription record ${SUBS_ID}`);
    expect(await sub_rows()).toEqual([
      expect.objectContaining({
        id: SUBS_ID,
        platform: "paypal",
        status: "active",
        interval: "month",
        interval_count: 1,
        amount: 24.52,
        amount_usd: 30.65,
        currency: "EUR",
        product_id: "PROD-1",
        to_npo_id: npo_id,
        from_id: "subscriber@test.com",
        next_billing: "2026-02-01T00:00:00.000Z",
      }),
    ]);
    expect((await donation_get(ORDER_ID))!.from_email).toBe(
      "subscriber@test.com"
    );
    expect(report_error_mock).not.toHaveBeenCalled();
  });

  it("lowercases subscriber email on both the donation and subscription rows", async () => {
    await seed_donation({
      frequency: "monthly",
      from_email: PLACEHOLDER_EMAIL,
    });

    const res = await deliver(
      activated_ev({
        subscriber: {
          email_address: "Subscriber@Test.COM",
          name: { given_name: "Sub", surname: "Scriber" },
        },
      })
    );

    expect(res.status).toBe(200);
    expect((await sub_rows())[0]!.from_id).toBe("subscriber@test.com");
    expect((await donation_get(ORDER_ID))!.from_email).toBe(
      "subscriber@test.com"
    );
  });

  it("treats a whitespace-only subscriber email as unroutable on activation", async () => {
    await seed_donation({
      frequency: "monthly",
      from_email: PLACEHOLDER_EMAIL,
    });

    const res = await deliver(
      activated_ev({
        subscriber: {
          email_address: "   ",
          name: { given_name: "Sub", surname: "Scriber" },
        },
      })
    );

    expect(res.status).toBe(200);
    expect(await sub_rows()).toHaveLength(0);
    expect(report_error_mock).toHaveBeenCalled();
  });

  it("cancels an approval that lands after the partner site ended its gift", async () => {
    await seed_donation({ frequency: "monthly" });
    await seed_partner_recurring(db(), {
      npo_id,
      donation_id: ORDER_ID,
      token: SUBS_ID,
    });
    await db()
      .update(partner_recurring)
      .set({ state: "ended", ended_at: "2026-01-01T00:00:00.000Z" });

    cancel_subscription_mock.mockRejectedValueOnce(new Error("paypal down"));

    const res = await deliver(activated_ev());

    expect(res.status).toBe(200);
    expect((await sub_rows())[0]!.status).toBe("inactive");
    expect(cancel_subscription_mock.mock.calls[0]![0]).toBe(SUBS_ID);
    // the failed cancel is held, and the cron's retry lands it
    expect(await held_stop()).toMatchObject({
      stop_kind: "paypal_subscription",
      stop_id: SUBS_ID,
      stop_confirmed_at: null,
    });
    expect(await retry_stops(db() as never)).toBe(1);
  });

  it("leaves a second delivery of the same activation as one row", async () => {
    await seed_donation({ frequency: "monthly" });

    await deliver(activated_ev());
    const res = await deliver(activated_ev());

    expect(res.status).toBe(200);
    expect(await sub_rows()).toHaveLength(1);
  });

  it("asks for redelivery when the donation is not there yet, writing no row", async () => {
    const res = await deliver(activated_ev());

    expect(res.status).toBe(500);
    expect(await sub_rows()).toHaveLength(0);
  });

  // defensive guard, not a paypal case: an ACTIVE subscription's subscriber
  // carries the payer's paypal account email; the spec only marks it optional
  it("guard: acknowledges and reports an activation with no subscriber email, writing no row", async () => {
    await seed_donation({ frequency: "monthly" });

    const res = await deliver(activated_ev({ subscriber: {} }));

    expect(res.status).toBe(200);
    expect(await res.text()).toMatch(/^not routable: /);
    expect(report_error_mock).toHaveBeenCalledOnce();
    expect(await sub_rows()).toHaveLength(0);
  });
});

describe("PAYMENT.CAPTURE.DENIED", () => {
  const denied_ev = () => ({
    id: "WH-DEN-1",
    event_type: "PAYMENT.CAPTURE.DENIED",
    resource: { id: CAPTURE_ID, status: "DECLINED", custom_id: ORDER_ID },
  });
  const notices = () =>
    enqueue_mock.mock.calls.flat().filter((m: any) => m.id === "fiat-notice");

  it("fails the donation and alerts ops once, however often it is delivered", async () => {
    await seed_donation();

    const first = await deliver(denied_ev());
    const again = await deliver(denied_ev());

    expect([first.status, again.status]).toEqual([200, 200]);
    expect((await donation_get(ORDER_ID))!.status).toBe("failed");
    const [notice, ...rest] = notices();
    expect(rest).toEqual([]);
    expect(notice.payload.alert.title).toBe("PayPal Capture Denied");
    expect(notice.payload.alert.body).toContain(CAPTURE_ID);
  });

  // the queue drops a second message under a dedupe key it already holds;
  // that drop is the queue's and is mocked here, so this pins the key alone
  it("keys every delivery's denial notice to the capture", async () => {
    await seed_donation();

    const res = await Promise.all([deliver(denied_ev()), deliver(denied_ev())]);

    expect(res.map((r) => r.status)).toEqual([200, 200]);
    expect(send_alert_mock).not.toHaveBeenCalled();
    const keys = new Set(notices().map((m: any) => m.dedupe));
    expect([...keys]).toEqual([`fiat.notice_paypal-denied_${CAPTURE_ID}`]);
  });

  it("acknowledges and reports a denial naming no donation here", async () => {
    const res = await deliver(denied_ev());

    expect(res.status).toBe(200);
    expect(await res.text()).toMatch(/^not routable: /);
    expect(report_error_mock).toHaveBeenCalledOnce();
    expect(send_alert_mock).not.toHaveBeenCalled();
  });

  it("leaves a settled donation settled", async () => {
    await seed_donation();
    await deliver(capture_ev());

    const res = await deliver(denied_ev());

    expect(res.status).toBe(200);
    expect((await donation_get(ORDER_ID))!.status).toBe("settled");
  });

  it("tells a partner site nothing of a denial that follows its settle", async () => {
    await seed_donation();
    await seed_partner(db(), { npo_id, donation_id: ORDER_ID });
    await deliver(capture_ev());

    const res = await deliver(denied_ev());

    expect(res.status).toBe(200);
    expect(await events_of(db(), npo_id)).toEqual([
      expect.objectContaining({ type: "payment.settled" }),
    ]);
  });

  it("fails the donation and alerts ops when a partner's payment event can't be written, and the sweep writes it later", async () => {
    await seed_donation();
    await seed_partner(db(), { npo_id, donation_id: ORDER_ID });

    const res = await with_events_broken(db(), () => deliver(denied_ev()));

    expect(res.status).toBe(200);
    expect((await donation_get(ORDER_ID))!.status).toBe("failed");
    expect(notices()).toHaveLength(1);
    expect(await events_of(db(), npo_id)).toEqual([]);

    expect(await reconcile_events(db() as unknown as DbOrTx)).toBe(1);
    expect(await events_of(db(), npo_id)).toEqual([
      expect.objectContaining({ type: "payment.failed" }),
    ]);
  });

  it("tells a partner site its payment failed once, however often the denial is delivered", async () => {
    await seed_donation();
    await seed_partner(db(), { npo_id, donation_id: ORDER_ID });

    await deliver(denied_ev());
    await deliver(denied_ev());

    expect(await events_of(db(), npo_id)).toEqual([
      expect.objectContaining({
        type: "payment.failed",
        data: expect.objectContaining({ reason: "capture_denied" }),
      }),
    ]);
    expect(partner_pushes()).toHaveLength(1);
  });
});

describe("PAYMENT.CAPTURE.PENDING", () => {
  it("reports why paypal is holding the capture and leaves the donation as it was", async () => {
    await seed_donation();

    const res = await deliver({
      event_type: "PAYMENT.CAPTURE.PENDING",
      resource: {
        id: CAPTURE_ID,
        status: "PENDING",
        custom_id: ORDER_ID,
        status_details: {
          reason: "RECEIVING_PREFERENCE_MANDATES_MANUAL_ACTION",
        },
      },
    });

    expect(res.status).toBe(200);
    expect(report_degraded_mock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: expect.stringContaining("pending") }),
      {
        capture_id: CAPTURE_ID,
        don_id: ORDER_ID,
        reason: "RECEIVING_PREFERENCE_MANDATES_MANUAL_ACTION",
      }
    );
    expect((await donation_get(ORDER_ID))!.status).toBe("intent");
  });
});

describe("CUSTOMER.DISPUTE.CREATED", () => {
  const dispute_ev = () => ({
    id: "WH-DSP-1",
    event_type: "CUSTOMER.DISPUTE.CREATED",
    resource_type: "dispute",
    resource: {
      dispute_id: "PP-D-1",
      status: "WAITING_FOR_SELLER_RESPONSE",
      reason: "MERCHANDISE_OR_SERVICE_NOT_RECEIVED",
      dispute_amount: { currency_code: "USD", value: "100.00" },
      disputed_transactions: [
        {
          seller_transaction_id: CAPTURE_ID,
          buyer: { email: "buyer@example.com", name: "Bea Buyer" },
        },
      ],
    },
  });

  it("alerts ops once per event, naming the charge and leaving the payer out", async () => {
    const res = await deliver(dispute_ev());

    expect(res.status).toBe(200);
    const [notice] = enqueue_mock.mock.calls.at(-1)!;
    expect(notice).toMatchObject({
      id: "fiat-notice",
      dedupe: "fiat.notice_paypal-dispute_WH-DSP-1",
    });
    const { alert } = notice.payload;
    expect(alert).toMatchObject({
      title: "PayPal dispute opened · $100.00 to unknown nonprofit",
      fields: [
        { name: "Disputed", value: "100.00 USD" },
        { name: "Reason", value: "Merchandise or service not received" },
      ],
      note: "No donation was settled by this charge, so nothing is recorded as owed.",
      action: { text: "Respond in the PayPal Resolution Center." },
      context: [`dispute PP-D-1 · charge ${CAPTURE_ID} · event WH-DSP-1`],
    });
    expect(alert).not.toHaveProperty("table");
    const sent = JSON.stringify(alert);
    expect(sent).not.toContain("buyer@example.com");
    expect(sent).not.toContain("Bea Buyer");
  });

  it("leaves out what paypal left off", async () => {
    const res = await deliver({
      id: "WH-DSP-2",
      event_type: "CUSTOMER.DISPUTE.CREATED",
      resource: {},
    });

    expect(res.status).toBe(200);
    const [notice] = enqueue_mock.mock.calls.at(-1)!;
    const { alert } = notice.payload;
    expect(JSON.stringify(alert)).not.toContain("undefined");
    expect(alert).toMatchObject({
      title: "PayPal dispute opened · unknown amount to unknown nonprofit",
      fields: [],
      context: ["event WH-DSP-2"],
    });
  });
});

describe("a dispute on a paid-grant $100 gift, on the real entry", () => {
  const DISPUTE_ID = "PP-D000-000-001";

  /** Jane Doe's settled paypal gift to Save the Kids on Sep 15: $90 granted
   * and paid out, $3.20 card fee, $4 tip and $6 of fee cover. `payout`
   * pending leaves the grant in the npo's balances */
  const paypal_gift = async (payout: "settled" | "pending" = "settled") => {
    const gift = await seed_card_gift(db(), { ...PAID_GRANT, payout });
    const npo_id = gift.npo_ids[0]!;
    await db()
      .update(donations)
      .set({
        via: "paypal",
        created_at: "2026-09-15T10:00:00.000Z",
        amount_base: 90,
        amount_tip: 4,
        amount_fee_allowance: 6,
      })
      .where(eq(donations.id, gift.id));
    await db()
      .update(npos)
      .set({ name: "Save the Kids" })
      .where(eq(npos.id, npo_id));
    await db()
      .update(donation_recipients)
      .set({ name: "Save the Kids" })
      .where(eq(donation_recipients.donation_id, gift.id));
    await db().insert(donation_donors).values({
      donation_id: gift.id,
      email: "jane@example.com",
      name: "Jane Doe",
    });
    return { ...gift, npo_id };
  };

  /** the alert's parties, named off the gift */
  const names_parties = (npo_id: number) => [
    expect.objectContaining({
      name: "Nonprofit",
      value: `Save the Kids (#${npo_id})`,
    }),
    expect.objectContaining({ name: "Donor", value: "Jane Doe" }),
  ];

  /** the dispute resource as paypal sends it on every dispute event */
  const dispute_resource = (
    charge: string,
    o: Record<string, unknown> = {}
  ) => ({
    dispute_id: DISPUTE_ID,
    create_time: "2026-10-01T12:00:00.000Z",
    update_time: "2026-10-01T12:00:00.000Z",
    disputed_transactions: [
      {
        seller_transaction_id: charge,
        transaction_status: "COMPLETED",
        seller: { merchant_id: "MERCHANT-1" },
        buyer: { name: "Bea Buyer" },
      },
    ],
    reason: "UNAUTHORISED",
    status: "WAITING_FOR_SELLER_RESPONSE",
    dispute_amount: { currency_code: "USD", value: "100.00" },
    dispute_life_cycle_stage: "CHARGEBACK",
    dispute_channel: "EXTERNAL",
    ...o,
  });

  const created_ev = (charge: string, o: Record<string, unknown> = {}) => ({
    id: "WH-DSP-CREATED",
    event_version: "1.0",
    create_time: "2026-10-01T12:00:05.000Z",
    resource_type: "dispute",
    event_type: "CUSTOMER.DISPUTE.CREATED",
    resource: dispute_resource(charge, o),
  });

  /** each owed row on any gift seeded, by the columns the tests read */
  const owed_rows = async () => {
    const gifts = await db().select({ id: donations.id }).from(donations);
    const rows = (
      await Promise.all(gifts.map((g) => owed_for_donation(g.id)))
    ).flat();
    return rows.map((o) => ({
      npo_id: o.npo_id,
      source: o.source,
      source_ref: o.source_ref,
      received_usd: o.received_usd,
      fee_processing_usd: o.fee_processing_usd,
      fee_dispute_usd: o.fee_dispute_usd,
      outstanding_usd: o.outstanding_usd,
    }));
  };

  beforeEach(() => {
    reverse_charge_mock.mockImplementation(real_reverse_charge);
  });

  it("records at filing what the npo received plus its card fee as owed, and the dispute open", async () => {
    const { id, sttl_id, npo_id } = await paypal_gift();

    const res = await deliver(created_ev(sttl_id));

    expect(res.status).toBe(200);
    expect(await owed_rows()).toEqual([
      {
        npo_id,
        source: "dispute",
        source_ref: DISPUTE_ID,
        received_usd: 90,
        fee_processing_usd: 3.2,
        fee_dispute_usd: 0,
        outstanding_usd: 93.2,
      },
    ]);
    expect(await disputes_of(db(), id)).toMatchObject([
      { id: DISPUTE_ID, status: "open", opened_at: "2026-10-01T12:00:00.000Z" },
    ]);
    expect((await donation_get(id))?.status).toBe("settled");
  });

  it("adds the chargeback fee paypal reports debiting the seller", async () => {
    const { sttl_id } = await paypal_gift();

    await deliver(
      created_ev(sttl_id, {
        fund_movements: [
          {
            party: "SELLER",
            type: "DEBIT",
            reason: "DISPUTE_SETTLEMENT",
            amount: { currency_code: "USD", value: "100.00" },
          },
          {
            party: "SELLER",
            type: "DEBIT",
            reason: "CHARGEBACK_FEE",
            amount: { currency_code: "USD", value: "20.00" },
          },
        ],
      })
    );

    expect(await owed_rows()).toMatchObject([
      { fee_dispute_usd: 20, outstanding_usd: 113.2 },
    ]);
  });

  it("records that share of what the npo received and its card fee for a dispute over $30 of the $100 capture", async () => {
    const { sttl_id } = await paypal_gift();

    await deliver(
      created_ev(sttl_id, {
        dispute_amount: { currency_code: "USD", value: "30.00" },
      })
    );

    expect(await owed_rows()).toMatchObject([
      { received_usd: 27, fee_processing_usd: 0.96, outstanding_usd: 27.96 },
    ]);
  });

  /** the ops notices the deliveries so far enqueued */
  const notices = () =>
    enqueue_mock.mock.calls
      .flat()
      .filter((m: any) => m.id === "fiat-notice")
      .map((m: any) => m.payload.alert);

  it("tells ops who the gift is from and to, what is recorded as owed, when to respond, and nothing of the payer", async () => {
    const { sttl_id, npo_id } = await paypal_gift();
    enqueue_mock.mockClear();

    await deliver(
      created_ev(sttl_id, { seller_response_due_date: "2026-10-21T07:00:00Z" })
    );

    expect(notices()).toEqual([
      expect.objectContaining({
        title: "PayPal dispute opened · $100.00 to Save the Kids",
      }),
    ]);
    const [alert] = notices();
    expect(alert.fields).toEqual([
      ...names_parties(npo_id),
      expect.objectContaining({
        name: "Disputed",
        value: "100.00 of 100.00 USD",
      }),
      expect.objectContaining({ name: "Reason", value: "Unauthorised" }),
      expect.objectContaining({ name: "Donated", value: "Sep 15, 2026" }),
      expect.objectContaining({
        name: "Respond by",
        value: "Oct 21, 2026, 07:00 UTC",
      }),
    ]);
    expect(alert.table.rows).toEqual([
      [`Save the Kids (#${npo_id})`, "90.00", "3.20", "0.00", "93.20"],
      ["Total", "—", "—", "—", "93.20"],
    ]);
    expect(alert.note).toContain("PayPal reported no chargeback fee.");
    expect(alert.action.text).toBe(
      "Respond in the PayPal Resolution Center by Oct 21, 2026, 07:00 UTC."
    );
  });

  it.each([
    "UNDER_REVIEW",
    "WAITING_FOR_BUYER_RESPONSE",
    "RESOLVED",
    undefined,
  ])(
    "asks for a response, with the deadline, whenever paypal names one, even while the dispute is %s",
    async (status) => {
      const { sttl_id } = await paypal_gift();
      enqueue_mock.mockClear();

      await deliver(
        created_ev(sttl_id, {
          status,
          seller_response_due_date: "2026-10-21T07:00:00Z",
        })
      );

      const [alert] = notices();
      expect(alert.action.text).toBe(
        "Respond in the PayPal Resolution Center by Oct 21, 2026, 07:00 UTC."
      );
      expect(alert.fields).toContainEqual(
        expect.objectContaining({
          name: "Respond by",
          value: "Oct 21, 2026, 07:00 UTC",
        })
      );
    }
  );

  it.each([
    "UNDER_REVIEW",
    "WAITING_FOR_BUYER_RESPONSE",
    "RESOLVED",
    undefined,
  ])(
    "asks for no response without a deadline while the dispute is %s",
    async (status) => {
      const { sttl_id } = await paypal_gift();
      enqueue_mock.mockClear();

      await deliver(created_ev(sttl_id, { status }));

      const [alert] = notices();
      expect(alert).not.toHaveProperty("action");
      expect(alert.fields.map((f: { name: string }) => f.name)).not.toContain(
        "Respond by"
      );
    }
  );

  it("asks for a response, with no date, while paypal waits on the seller and names none", async () => {
    const { sttl_id } = await paypal_gift();
    enqueue_mock.mockClear();

    await deliver(
      created_ev(sttl_id, { status: "WAITING_FOR_SELLER_RESPONSE" })
    );

    const [alert] = notices();
    expect(alert.action.text).toBe("Respond in the PayPal Resolution Center.");
  });

  it("links the resolution center, lists the ids, and leaves the payer out", async () => {
    const { id, sttl_id } = await paypal_gift();
    enqueue_mock.mockClear();
    await deliver(created_ev(sttl_id));
    const [alert] = notices();
    expect(alert.action.url).toMatch(/resolutioncenter/);
    expect(alert.context).toEqual([
      `donation ${id} · dispute ${DISPUTE_ID} · charge ${sttl_id} · event WH-DSP-CREATED`,
    ]);
    expect(JSON.stringify(alert)).not.toContain("Bea Buyer");
  });

  it("names no respond-by date paypal didn't send", async () => {
    const { sttl_id } = await paypal_gift();
    enqueue_mock.mockClear();

    await deliver(created_ev(sttl_id));

    const [alert] = notices();
    expect(alert.fields.map((f: { name: string }) => f.name)).not.toContain(
      "Respond by"
    );
    expect(alert.action.text).toBe("Respond in the PayPal Resolution Center.");
  });

  describe("the opened alert, for a $6 gift to Save the Kids", () => {
    const DON = "98bc019c-3f2a-4d1e-9b7c-5e0a1f2d3c4b";
    const CHARGE = "8MC02395TT1228219";
    const EV = "WH-5GV39823K0583441R-0BC27474SJ0418034";

    /** Jane Doe's $6 gift on Nov 20, settled to npo #4: $4.40 granted and
     * paid out, $0.51 card fee */
    const seed_example = async () => {
      // npos.id is GENERATED ALWAYS: the example's #4 needs the override
      await db().execute(
        sql`insert into npos (id, registration_number, name, endow_designation, overview_pt, hq_country, published, active) overriding system value values (4, 'EIN-SAVE-THE-KIDS', 'Save the Kids', 'Charity', '[]', 'United States', true, true)`
      );
      await db().insert(donations).values({
        id: DON,
        upusd: 1,
        status: "settled",
        amount_base: 6,
        amount_tip: 0,
        amount_fee_allowance: 0,
        currency: "USD",
        frequency: "one-time",
        source: "bg-marketplace",
        via: "paypal",
        created_at: "2026-11-20T15:04:00.000Z",
      });
      await db().insert(donation_settlements).values({
        donation_id: DON,
        sttl_id: CHARGE,
        date: "2026-11-20T15:05:00.000Z",
        currency: "USD",
        net: 5.49,
        fee: 0.51,
      });
      await db()
        .insert(dists)
        .values({
          id: `dist-${DON}`,
          donation_id: DON,
          status: "settled",
          date_created: "2026-11-20T15:05:00.000Z",
          to_id: 4,
          to_name: "Save the Kids",
          amount: 6,
          amount_usd: 6,
          amount_denom: "USD",
          net: 4.4,
          fee_base: 1.09,
          fee_fsa: 0,
          fee_processing: 0.51,
          alloc: { liq: 0, lock: 0, cash: 100 },
        });
      await db()
        .insert(payouts)
        .values({
          id: `payout-dist-${DON}`,
          source_id: `dist-${DON}`,
          npo_id: 4,
          source: "donation",
          date: "2026-11-21T00:00:00.000Z",
          amount: 4.4,
          type: "settled",
          settled_date: "2026-11-22T00:00:00.000Z",
        });
      await db().insert(donation_recipients).values({
        donation_id: DON,
        npo_id: 4,
        name: "Save the Kids",
        type: "npo",
      });
      await db().insert(donation_donors).values({
        donation_id: DON,
        email: "jane@example.com",
        name: "Jane Doe",
      });
    };

    it("is every part of the alert, built from the donation and the dispute", async () => {
      await seed_example();
      enqueue_mock.mockClear();

      await deliver({
        ...created_ev(CHARGE, {
          dispute_id: "PP-R-YCD-654975725",
          dispute_amount: { currency_code: "USD", value: "6.00" },
          seller_response_due_date: "2026-12-10T23:59:59.000Z",
          disputed_transactions: [
            {
              seller_transaction_id: CHARGE,
              buyer: { name: "Bea Buyer" },
            },
          ],
        }),
        id: EV,
      });

      expect(notices()).toEqual([
        {
          type: "NOTICE",
          from: "paypal-webhook-production",
          title: "PayPal dispute opened · $6.00 to Save the Kids",
          summary: "PayPal dispute opened: $6.00 to Save the Kids",
          fields: [
            {
              name: "Nonprofit",
              value: "Save the Kids (#4)",
              inline: true,
              url: "https://www.better.giving/admin/4",
            },
            { name: "Donor", value: "Jane Doe", inline: true },
            { name: "Disputed", value: "6.00 of 6.00 USD", inline: true },
            { name: "Reason", value: "Unauthorised", inline: true },
            { name: "Donated", value: "Nov 20, 2026", inline: true },
            {
              name: "Respond by",
              value: "Dec 10, 2026, 23:59 UTC",
              inline: true,
            },
          ],
          table: {
            columns: [
              { name: "Party" },
              { name: "Received (USD)", align: "right" },
              { name: "Card fee (USD)", align: "right" },
              { name: "Dispute fee (USD)", align: "right" },
              { name: "Owed (USD)", align: "right" },
            ],
            rows: [
              ["Save the Kids (#4)", "4.40", "0.51", "0.00", "4.91"],
              ["Total", "—", "—", "—", "4.91"],
            ],
          },
          note: "PayPal reported no chargeback fee.\nDonation stays settled until a chargeback reverses it; what's owed comes out of next grants and is credited back if we win.",
          action: {
            text: "Respond in the PayPal Resolution Center by Dec 10, 2026, 23:59 UTC.",
            // built from mocked PAYPAL_WEB_URL
            url: "https://www.sandbox.paypal.com/resolutioncenter/",
          },
          context: [
            `donation ${DON} · dispute PP-R-YCD-654975725 · charge ${CHARGE} · event ${EV}`,
          ],
        },
      ]);
    });
  });

  it("builds the resolution center action URL from paypal_env.web_url, independent of api_url", async () => {
    const { sttl_id } = await paypal_gift();
    enqueue_mock.mockClear();
    const prev = paypal_env.web_url;
    paypal_env.web_url = "https://www.paypal.com";
    try {
      await deliver(created_ev(sttl_id));
      expect(notices()[0].action?.url).toBe(
        "https://www.paypal.com/resolutioncenter/"
      );
    } finally {
      paypal_env.web_url = prev;
    }
  });

  it.each([
    ["the whole charge", "100.00", "settled until a chargeback reverses it"],
    ["$30 of it", "30.00", "settled even if PayPal charges this part back"],
  ])("tells ops what a reversal of %s will do", async (_, value, says) => {
    const { sttl_id } = await paypal_gift();
    enqueue_mock.mockClear();

    await deliver(
      created_ev(sttl_id, {
        dispute_amount: { currency_code: "USD", value },
      })
    );

    expect(notices()[0].note).toContain(`Donation stays ${says};`);
  });

  it("changes nothing further on a redelivered filing, and tells ops nothing again", async () => {
    const { sttl_id } = await paypal_gift();
    await deliver(created_ev(sttl_id));
    const recorded = await owed_rows();
    enqueue_mock.mockClear();

    const res = await deliver(created_ev(sttl_id));

    expect(res.status).toBe(200);
    expect(await owed_rows()).toEqual(recorded);
    expect(notices()).toEqual([]);
  });

  /** paypal's chargeback of the whole capture: a refund resource, its
   * amount negative */
  const reversed_ev = (charge: string) => ({
    id: "WH-REVERSED-1",
    event_version: "1.0",
    create_time: "2026-10-01T12:00:10.000Z",
    resource_type: "refund",
    event_type: "PAYMENT.CAPTURE.REVERSED",
    resource: {
      id: "REV-1",
      status: "COMPLETED",
      amount: { value: "-100.00", currency_code: "USD" },
      links: [
        {
          rel: "up",
          method: "GET",
          href: `https://api.paypal.com/v2/payments/captures/${charge}`,
        },
      ],
    },
  });

  /** what the npo has given back so far: what left its balances, plus what
   * it owes */
  const npo_debit = async (npo_id: number, before: number) => {
    const [row] = await owed_rows();
    return (
      before - (await balance_of(db(), npo_id)) + (row?.outstanding_usd ?? 0)
    );
  };

  const deliver_in = async (sttl_id: string, order: readonly string[]) => {
    for (const e of order) {
      const res = await deliver(
        e === "created" ? created_ev(sttl_id) : reversed_ev(sttl_id)
      );
      expect(res.status).toBe(200);
    }
  };

  it.each([
    ["filed first", ["created", "reversed"]],
    ["reversed first", ["reversed", "created"]],
  ] as const)(
    "%s, owes the npo's $93.20 once, reverses the gift and books no loss",
    async (_, order) => {
      const { id, sttl_id, npo_id } = await paypal_gift();

      await deliver_in(sttl_id, order);

      expect(await owed_rows()).toMatchObject([
        {
          npo_id,
          received_usd: 90,
          fee_processing_usd: 3.2,
          outstanding_usd: 93.2,
        },
      ]);
      expect((await donation_get(id))?.status).toBe("refunded_loss");
      expect((await loss_log_list({ limit: 100 })).items).toEqual([]);
    }
  );

  it("filed after paypal reversed the gift, tells ops it is on record and nothing more is owed", async () => {
    const { sttl_id } = await paypal_gift();
    await deliver(reversed_ev(sttl_id));
    enqueue_mock.mockClear();

    await deliver(created_ev(sttl_id));

    expect(notices()).toEqual([
      expect.objectContaining({
        title: "PayPal dispute opened · $100.00 to Save the Kids",
        note: "The donation was already refunded_loss, so nothing more is recorded as owed.",
      }),
    ]);
    expect(notices()[0]).not.toHaveProperty("table");
  });

  it("filed with the grant still in the npo's balances, then reversed, debits the npo its $93.20 once", async () => {
    const { sttl_id, npo_id } = await paypal_gift("pending");
    const before = await balance_of(db(), npo_id);

    await deliver_in(sttl_id, ["created", "reversed"]);

    expect(await npo_debit(npo_id, before)).toBeCloseTo(93.2, 10);
    expect((await loss_log_list({ limit: 100 })).items).toEqual([]);
  });

  const resolved_ev = (
    charge: string,
    outcome_code: string,
    o: Record<string, unknown> = {}
  ) => ({
    id: `WH-DSP-RESOLVED-${outcome_code}`,
    event_version: "1.0",
    create_time: "2026-11-01T12:00:05.000Z",
    resource_type: "dispute",
    event_type: "CUSTOMER.DISPUTE.RESOLVED",
    resource: dispute_resource(charge, {
      update_time: "2026-11-01T12:00:00.000Z",
      status: "RESOLVED",
      dispute_outcome: { outcome_code },
      ...o,
    }),
  });

  describe("a second dispute on the payment, the first closed with no decision", () => {
    const SECOND = "PP-D000-000-002";
    const disputes_charged_back = async (id: string) =>
      (await takes_of(db() as unknown as DbOrTx, id))
        .filter((t) => t.chargeback_ref)
        .map((t) => t.dispute_id);
    /** the first dispute filed, then closed NONE and the second filed, in
     * `order` */
    const second_filed = async (order: "none first" | "second first") => {
      const gift = await paypal_gift();
      await deliver(created_ev(gift.sttl_id));
      const none = resolved_ev(gift.sttl_id, "NONE");
      const second = created_ev(gift.sttl_id, { dispute_id: SECOND });
      for (const ev of order === "none first" ? [none, second] : [second, none])
        await deliver(ev);
      enqueue_mock.mockClear();
      return gift;
    };

    it("closed NONE, undoes the first's take, tells ops nothing, and changes nothing on redelivery", async () => {
      const { sttl_id } = await paypal_gift();
      await deliver(created_ev(sttl_id));
      enqueue_mock.mockClear();

      const none = resolved_ev(sttl_id, "NONE");
      await deliver(none);
      const closed = await owed_rows();
      const entries = await db().select().from(owed_entries);
      const res = await deliver(none);

      expect(res.status).toBe(200);
      expect(closed).toMatchObject([{ outstanding_usd: 0 }]);
      expect(await owed_rows()).toEqual(closed);
      expect(await db().select().from(owed_entries)).toEqual(entries);
      expect(notices()).toEqual([]);
    });

    it.each(["none first", "second first"] as const)(
      "%s, the second owes the whole charge, and its win leaves nothing owed",
      async (order) => {
        const { sttl_id } = await second_filed(order);
        const filed = await owed_rows();

        await deliver(
          resolved_ev(sttl_id, "RESOLVED_SELLER_FAVOUR", {
            dispute_id: SECOND,
          })
        );

        expect(filed).toMatchObject([{ outstanding_usd: 93.2 }]);
        expect(await owed_rows()).toMatchObject([{ outstanding_usd: 0 }]);
        expect(notices()).toEqual([]);
      }
    );

    it("a chargeback is the second's, and reverses the gift", async () => {
      const { id, sttl_id } = await second_filed("none first");

      await deliver(reversed_ev(sttl_id));

      expect((await donation_get(id))?.status).toBe("refunded_loss");
      expect(await disputes_charged_back(id)).toEqual([SECOND]);
    });
  });

  /** paypal's refund of `value` off the capture, `total` refunded to date */
  const refunded_ev = (
    charge: string,
    id: string,
    value: string,
    total: string
  ) => ({
    id: `WH-${id}`,
    event_version: "1.0",
    create_time: "2026-10-01T11:00:00.000Z",
    resource_type: "refund",
    event_type: "PAYMENT.CAPTURE.REFUNDED",
    resource: {
      id,
      status: "COMPLETED",
      amount: { value, currency_code: "USD" },
      seller_payable_breakdown: {
        total_refunded_amount: { value: total, currency_code: "USD" },
      },
      links: [
        {
          rel: "up",
          method: "GET",
          href: `https://api.paypal.com/v2/payments/captures/${charge}`,
        },
      ],
    },
  });

  it("a $30 refund, then a dispute over the other $70 won, leaves the refund's share owed", async () => {
    const { sttl_id } = await paypal_gift();
    await deliver(refunded_ev(sttl_id, "REF-30", "30.00", "30.00"));

    await deliver(
      created_ev(sttl_id, {
        dispute_amount: { currency_code: "USD", value: "70.00" },
      })
    );
    const filed = await owed_rows();
    await deliver(resolved_ev(sttl_id, "RESOLVED_SELLER_FAVOUR"));

    expect(filed).toMatchObject([{ outstanding_usd: 93.2 }]);
    expect(await owed_rows()).toMatchObject([
      { received_usd: 90, outstanding_usd: 27.96 },
    ]);
  });

  it.each(["PAYMENT.CAPTURE.REFUNDED", "PAYMENT.CAPTURE.REVERSED"])(
    "a $30 dispute won, then %s of $40, owes the $40's share",
    async (event_type) => {
      const { sttl_id } = await paypal_gift();
      await deliver(
        created_ev(sttl_id, {
          dispute_amount: { currency_code: "USD", value: "30.00" },
        })
      );
      await deliver(resolved_ev(sttl_id, "RESOLVED_SELLER_FAVOUR"));
      const ev = refunded_ev(sttl_id, "REF-40", "40.00", "40.00");

      const res = await deliver(
        event_type === "PAYMENT.CAPTURE.REFUNDED"
          ? ev
          : {
              ...ev,
              event_type,
              resource: {
                ...ev.resource,
                amount: { value: "-40.00", currency_code: "USD" },
              },
            }
      );

      expect(res.status).toBe(200);
      expect(await owed_rows()).toMatchObject([{ outstanding_usd: 37.28 }]);
    }
  );

  it("a $30 chargeback won before paypal delivers its filing credits it back, and the late filing records nothing", async () => {
    const { sttl_id } = await paypal_gift();
    const ev = refunded_ev(sttl_id, "REV-30", "30.00", "30.00");
    await deliver({
      ...ev,
      event_type: "PAYMENT.CAPTURE.REVERSED",
      resource: {
        ...ev.resource,
        amount: { value: "-30.00", currency_code: "USD" },
      },
    });
    const reversed = await owed_rows();
    const thirty = { dispute_amount: { currency_code: "USD", value: "30.00" } };

    await deliver(resolved_ev(sttl_id, "RESOLVED_SELLER_FAVOUR", thirty));
    await deliver(created_ev(sttl_id, thirty));

    expect(reversed).toMatchObject([{ outstanding_usd: 27.96 }]);
    expect(await owed_rows()).toMatchObject([{ outstanding_usd: 0 }]);
  });

  it("a second dispute that adds nothing says so without pointing at a table", async () => {
    const { sttl_id } = await paypal_gift();
    await deliver(created_ev(sttl_id));
    enqueue_mock.mockClear();

    await deliver({
      ...created_ev(sttl_id, { dispute_id: "PP-R-SECOND" }),
      id: "WH-DSP-SECOND",
    });

    const [alert] = notices();
    expect(alert.note).toContain("Nothing more recorded as owed");
    // the rows may all be settled, and then there is no table to point at
    expect(alert.note).not.toMatch(/table/i);
  });

  it("resolved NONE after a refund and a dispute grew the refund's row, undoes the dispute's take and tells ops nothing", async () => {
    const { sttl_id } = await paypal_gift();
    await deliver(refunded_ev(sttl_id, "REF-30", "30.00", "30.00"));
    await deliver(
      created_ev(sttl_id, {
        dispute_amount: { currency_code: "USD", value: "70.00" },
      })
    );
    enqueue_mock.mockClear();

    await deliver(resolved_ev(sttl_id, "NONE"));

    expect(await owed_rows()).toMatchObject([{ outstanding_usd: 27.96 }]);
    expect(notices()).toEqual([]);
  });

  it("resolved NONE on a dispute that recorded nothing, tells ops nothing", async () => {
    const { sttl_id } = await paypal_gift();
    await deliver(refunded_ev(sttl_id, "REF-30", "30.00", "30.00"));
    enqueue_mock.mockClear();

    await deliver(resolved_ev(sttl_id, "NONE"));

    expect(notices()).toEqual([]);
  });

  /** paypal's chargeback of `value` off the capture */
  const chargeback_ev = (charge: string, value: string) => {
    const ev = reversed_ev(charge);
    return {
      ...ev,
      resource: {
        ...ev.resource,
        amount: { value: `-${value}`, currency_code: "USD" },
      },
    };
  };

  /** dispute `dispute_id` filed over `value`, charged back and lost */
  const lost_dispute = async (
    charge: string,
    dispute_id: string,
    value: string
  ) => {
    await deliver(
      created_ev(charge, {
        dispute_id,
        dispute_amount: { currency_code: "USD", value },
        // filed after any refund already delivered: a dispute of its own,
        // not the claim that refund paid
        create_time: new Date().toISOString(),
      })
    );
    await deliver(chargeback_ev(charge, value));
    await deliver(resolved_ev(charge, "RESOLVED_BUYER_FAVOUR", { dispute_id }));
  };

  it("a $30 refund, then a dispute paypal states no amount for, owes the whole charge and a win leaves the refund's share", async () => {
    const { sttl_id } = await paypal_gift();
    await deliver(refunded_ev(sttl_id, "REF-30", "30.00", "30.00"));

    await deliver(created_ev(sttl_id, { dispute_amount: undefined }));
    const filed = await owed_rows();
    await deliver(resolved_ev(sttl_id, "RESOLVED_SELLER_FAVOUR"));

    expect(filed).toMatchObject([{ outstanding_usd: 93.2 }]);
    expect(await owed_rows()).toMatchObject([{ outstanding_usd: 27.96 }]);
  });

  it("a $40 dispute lost, then a refund of the other $60, reverses the gift owing the npo's whole $93.20", async () => {
    const { id, sttl_id } = await paypal_gift();
    await lost_dispute(sttl_id, DISPUTE_ID, "40.00");

    const res = await deliver(refunded_ev(sttl_id, "REF-60", "60.00", "60.00"));

    expect(res.status).toBe(200);
    expect(await owed_rows()).toMatchObject([{ outstanding_usd: 93.2 }]);
    expect((await donation_get(id))?.status).toBe("refunded_loss");
  });

  it("a $30 dispute lost, then a $20 refund, records half the charge", async () => {
    const { id, sttl_id } = await paypal_gift();
    await lost_dispute(sttl_id, DISPUTE_ID, "30.00");

    await deliver(refunded_ev(sttl_id, "REF-20", "20.00", "20.00"));

    expect(await owed_rows()).toMatchObject([
      { received_usd: 45, fee_processing_usd: 1.6, outstanding_usd: 46.6 },
    ]);
    expect((await donation_get(id))?.status).toBe("settled");
  });

  it("T1: a $10 refund, a $30 dispute lost, then a $60 dispute won, leaves the $40 taken owed", async () => {
    const { sttl_id } = await paypal_gift();
    await deliver(refunded_ev(sttl_id, "REF-10", "10.00", "10.00"));
    await lost_dispute(sttl_id, "PP-D0", "30.00");

    await deliver(
      created_ev(sttl_id, {
        dispute_amount: { currency_code: "USD", value: "60.00" },
      })
    );
    await deliver(resolved_ev(sttl_id, "RESOLVED_SELLER_FAVOUR"));

    expect(await owed_rows()).toMatchObject([{ outstanding_usd: 37.28 }]);
  });

  it("T2: a $30 refund, a $30 dispute lost, then a refund of the last $40, reverses the gift owing $93.20", async () => {
    const { id, sttl_id } = await paypal_gift();
    await deliver(refunded_ev(sttl_id, "REF-30", "30.00", "30.00"));
    await lost_dispute(sttl_id, "PP-D0", "30.00");

    await deliver(refunded_ev(sttl_id, "REF-40", "40.00", "70.00"));

    expect(await owed_rows()).toMatchObject([{ outstanding_usd: 93.2 }]);
    expect((await donation_get(id))?.status).toBe("refunded_loss");
  });

  it("T3: on a grant still pending, a $30 refund then a $70 dispute owes the dispute's own $65.24", async () => {
    const { sttl_id } = await paypal_gift("pending");
    await deliver(refunded_ev(sttl_id, "REF-30", "30.00", "30.00"));

    await deliver(
      created_ev(sttl_id, {
        dispute_amount: { currency_code: "USD", value: "70.00" },
      })
    );

    expect(await owed_rows()).toMatchObject([
      { received_usd: 63, fee_processing_usd: 2.24, outstanding_usd: 65.24 },
    ]);
  });

  it.each([
    ["30.00", 27.96],
    ["50.00", 46.6],
  ])(
    "T4: a $%s refund, then a dispute over the same amount won, leaves the refund's share to the cent",
    async (value, left) => {
      const { sttl_id } = await paypal_gift();
      await deliver(refunded_ev(sttl_id, "REF-1", value, value));

      await deliver(
        created_ev(sttl_id, {
          dispute_amount: { currency_code: "USD", value },
        })
      );
      await deliver(resolved_ev(sttl_id, "RESOLVED_SELLER_FAVOUR"));

      expect(await owed_rows()).toMatchObject([{ outstanding_usd: left }]);
    }
  );

  it("T5: a $30 dispute lost, then a $70 dispute won, leaves the lost $30's share", async () => {
    const { sttl_id } = await paypal_gift();
    await lost_dispute(sttl_id, "PP-D0", "30.00");

    await deliver(
      created_ev(sttl_id, {
        dispute_amount: { currency_code: "USD", value: "70.00" },
      })
    );
    await deliver(resolved_ev(sttl_id, "RESOLVED_SELLER_FAVOUR"));

    expect(await owed_rows()).toMatchObject([{ outstanding_usd: 27.96 }]);
  });

  it("won with no filing on record while a refund's share is owed, tells ops once that nothing was credited", async () => {
    const { sttl_id, npo_id } = await paypal_gift();
    await deliver(refunded_ev(sttl_id, "REF-40", "40.00", "40.00"));
    const owed = await owed_rows();
    enqueue_mock.mockClear();

    const won = resolved_ev(sttl_id, "RESOLVED_SELLER_FAVOUR");
    await deliver(won);
    const res = await deliver(won);

    expect(res.status).toBe(200);
    expect(await owed_rows()).toEqual(owed);
    expect(notices()).toEqual([
      expect.objectContaining({
        title:
          "PayPal dispute won, nothing credited · $100.00 to Save the Kids",
      }),
    ]);
    const [alert] = notices();
    expect(alert.fields).toEqual(expect.arrayContaining(names_parties(npo_id)));
    expect(alert.table.rows).toEqual([
      [`Save the Kids (#${npo_id})`, "36.00", "1.28", "0.00", "37.28"],
      ["Total", "—", "—", "—", "37.28"],
    ]);
    expect(alert.note).toContain("credit it by hand on Amounts owed");
    expect(alert).not.toHaveProperty("action");
  });

  it("credits what the filing recorded back to nothing outstanding on a seller win", async () => {
    const { id, sttl_id } = await paypal_gift();
    await deliver(created_ev(sttl_id));

    const res = await deliver(resolved_ev(sttl_id, "RESOLVED_SELLER_FAVOUR"));

    expect(res.status).toBe(200);
    expect(await owed_rows()).toMatchObject([
      { received_usd: 90, outstanding_usd: 0 },
    ]);
    expect(await disputes_of(db(), id)).toMatchObject([
      { id: DISPUTE_ID, status: "won", closed_at: "2026-11-01T12:00:00.000Z" },
    ]);
    expect((await donation_get(id))?.status).toBe("settled");
  });

  it("won after paypal reversed the gift, tells ops once to restore it by hand", async () => {
    const { id, sttl_id, npo_id } = await paypal_gift();
    await deliver_in(sttl_id, ["created", "reversed"]);
    const owed = await owed_rows();
    enqueue_mock.mockClear();

    await deliver(resolved_ev(sttl_id, "RESOLVED_SELLER_FAVOUR"));
    const res = await deliver(resolved_ev(sttl_id, "RESOLVED_SELLER_FAVOUR"));

    expect(res.status).toBe(200);
    expect(notices()).toEqual([
      expect.objectContaining({
        title:
          "PayPal dispute won on a reversed donation · $100.00 to Save the Kids",
      }),
    ]);
    const [alert] = notices();
    expect(alert.fields).toEqual(expect.arrayContaining(names_parties(npo_id)));
    expect(alert.context[0]).toContain(`donation ${id}`);
    expect(alert.note).toContain("already refunded_loss");
    expect(alert.note).toContain("by hand");
    expect(alert).not.toHaveProperty("table");
    expect(await owed_rows()).toEqual(owed);
  });

  it.each(["CANCELED_BY_BUYER", "DENIED", "RESOLVED_WITH_PAYOUT"])(
    "credits what the filing recorded back to nothing outstanding when resolved %s, the money kept",
    async (outcome) => {
      const { id, sttl_id } = await paypal_gift();
      await deliver(created_ev(sttl_id));

      const res = await deliver(resolved_ev(sttl_id, outcome));

      expect(res.status).toBe(200);
      expect(await owed_rows()).toMatchObject([
        { received_usd: 90, outstanding_usd: 0 },
      ]);
      expect((await donation_get(id))?.status).toBe("settled");
    }
  );

  it("changes nothing further on a redelivered resolution that credited back", async () => {
    const { sttl_id } = await paypal_gift();
    await deliver(created_ev(sttl_id));
    await deliver(resolved_ev(sttl_id, "CANCELED_BY_BUYER"));
    const credited = await owed_rows();
    const entries = await db().select().from(owed_entries);
    enqueue_mock.mockClear();

    const res = await deliver(resolved_ev(sttl_id, "CANCELED_BY_BUYER"));

    expect(res.status).toBe(200);
    expect(await owed_rows()).toEqual(credited);
    expect(await db().select().from(owed_entries)).toEqual(entries);
    expect(notices()).toEqual([]);
  });

  it.each([
    [
      "an outcome it doesn't know",
      { outcome_code: "SOMETHING_NEW" },
      "SOMETHING_NEW",
    ],
    ["no outcome", undefined, "with no outcome"],
  ])(
    "resolved with %s, keeps what is owed and tells ops to settle it by hand",
    async (_, dispute_outcome, says) => {
      const { sttl_id, npo_id } = await paypal_gift();
      await deliver(created_ev(sttl_id));
      const owed = await owed_rows();
      enqueue_mock.mockClear();

      const res = await deliver(
        resolved_ev(sttl_id, "UNUSED", { dispute_outcome })
      );

      expect(res.status).toBe(200);
      expect(await owed_rows()).toEqual(owed);
      expect(notices()).toEqual([
        expect.objectContaining({
          title: "PayPal dispute resolved · $100.00 to Save the Kids",
        }),
      ]);
      const [alert] = notices();
      expect(alert.fields).toEqual(
        expect.arrayContaining(names_parties(npo_id))
      );
      expect(alert.table.rows).toEqual([
        [`Save the Kids (#${npo_id})`, "90.00", "3.20", "0.00", "93.20"],
        ["Total", "—", "—", "—", "93.20"],
      ]);
      expect(alert.note).toContain(`Resolved ${says}`);
      expect(alert).not.toHaveProperty("action");
    }
  );

  it("resolved with no outcome tells ops nothing when every row it filed is already settled", async () => {
    const { sttl_id } = await paypal_gift();
    await deliver(created_ev(sttl_id));
    // credited back in full: nothing left to credit or write off by hand
    await db().update(owed_amounts).set({
      credited_back_usd: 93.2,
      credited_back_at: new Date().toISOString(),
    });
    enqueue_mock.mockClear();

    const res = await deliver(
      resolved_ev(sttl_id, "UNUSED", { dispute_outcome: undefined })
    );

    expect(res.status).toBe(200);
    expect(await owed_rows()).toMatchObject([{ outstanding_usd: 0 }]);
    expect(notices()).toEqual([]);
  });

  it("reports a win it can't credit, on a charge settling a gift paid on another rail, and acknowledges it", async () => {
    const { sttl_id } = await seed_card_gift(db(), PAID_GRANT);

    const res = await deliver(resolved_ev(sttl_id, "RESOLVED_SELLER_FAVOUR"));

    expect(res.status).toBe(200);
    expect(report_error_mock).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("wrong_rail"),
      }),
      expect.objectContaining({ dispute_id: DISPUTE_ID })
    );
  });

  it.each([
    ["a dispute opened at paypal", { dispute_channel: "INTERNAL" }],
    ["a bank's inquiry", { dispute_life_cycle_stage: "INQUIRY" }],
  ])(
    "%s resolved RESOLVED_BUYER_FAVOUR, records it lost, leaves the reversal to paypal's own event and tells ops nothing",
    async (_, kind) => {
      const { id, sttl_id } = await paypal_gift();
      await deliver(created_ev(sttl_id));
      const owed = await owed_rows();
      enqueue_mock.mockClear();

      const res = await deliver(
        resolved_ev(sttl_id, "RESOLVED_BUYER_FAVOUR", kind)
      );

      expect(res.status).toBe(200);
      expect((await donation_get(id))?.status).toBe("settled");
      expect(await owed_rows()).toEqual(owed);
      expect(await disputes_of(db(), id)).toMatchObject([
        {
          id: DISPUTE_ID,
          status: "lost",
          closed_at: "2026-11-01T12:00:00.000Z",
        },
      ]);
      expect(notices()).toEqual([]);
    }
  );

  describe("an outcome after another was recorded, the first standing", () => {
    const APPEAL = "2026-11-05T12:00:00.000Z";
    const thirty = { dispute_amount: { currency_code: "USD", value: "30.00" } };
    const won_ev = (sttl_id: string, at?: string) =>
      resolved_ev(sttl_id, "RESOLVED_SELLER_FAVOUR", {
        ...thirty,
        // paypal may keep sending the old deadline: only an opened alert shows it
        seller_response_due_date: "2026-10-21T07:00:00Z",
        ...(at && { update_time: at }),
      });
    const lost_ev = (sttl_id: string, at?: string) =>
      resolved_ev(sttl_id, "RESOLVED_BUYER_FAVOUR", {
        ...thirty,
        ...(at && { update_time: at }),
      });
    /** paypal's REVERSED of the dispute's $30 */
    const reversed_thirty = (sttl_id: string) => {
      const ev = refunded_ev(sttl_id, "REV-30", "30.00", "30.00");
      return {
        ...ev,
        event_type: "PAYMENT.CAPTURE.REVERSED",
        resource: {
          ...ev.resource,
          amount: { value: "-30.00", currency_code: "USD" },
        },
      };
    };
    /** the ops alerts of an outcome that changed, by their dedupe id */
    const changed = () =>
      enqueue_mock.mock.calls
        .flat()
        .filter(
          (m: any) =>
            m.id === "fiat-notice" &&
            m.payload.alert.title.startsWith("PayPal dispute outcome changed")
        )
        .map((m: any) => ({ id: m.payload.id, alert: m.payload.alert }));

    it("won after it was lost, credits nothing, keeps its chargeback owed once, and tells ops per event", async () => {
      const { id, sttl_id, npo_id } = await paypal_gift();
      await deliver(created_ev(sttl_id, thirty));
      await deliver(lost_ev(sttl_id));
      expect(await owed_rows()).toMatchObject([{ outstanding_usd: 27.96 }]);

      await deliver(won_ev(sttl_id, APPEAL));
      await deliver(won_ev(sttl_id, APPEAL));
      await deliver(reversed_thirty(sttl_id));
      await deliver(reversed_thirty(sttl_id));

      expect(await owed_rows()).toMatchObject([{ outstanding_usd: 27.96 }]);
      expect(await disputes_of(db(), id)).toMatchObject([
        { id: DISPUTE_ID, status: "lost" },
      ]);
      const alerts = changed();
      expect(new Set(alerts.map((a) => a.id)).size).toBe(1);
      expect(alerts[0]!.alert).toMatchObject({
        title: "PayPal dispute outcome changed · $30.00 to Save the Kids",
        fields: expect.arrayContaining(names_parties(npo_id)),
        note: "Won after it was recorded lost. The chargeback stays owed; credit it by hand if PayPal returned the money.",
      });
      expect(alerts[0]!.alert).not.toHaveProperty("table");
      expect(
        alerts[0]!.alert.fields.map((f: { name: string }) => f.name)
      ).not.toContain("Respond by");
    });

    it("lost on appeal after it was won, re-owes nothing, stays won, and tells ops", async () => {
      const { id, sttl_id } = await paypal_gift();
      await deliver(created_ev(sttl_id, thirty));
      await deliver(won_ev(sttl_id));
      expect(await owed_rows()).toMatchObject([{ outstanding_usd: 0 }]);

      await deliver(lost_ev(sttl_id, APPEAL));
      await deliver(lost_ev(sttl_id, APPEAL));

      expect(await owed_rows()).toMatchObject([{ outstanding_usd: 0 }]);
      expect(await disputes_of(db(), id)).toMatchObject([
        { id: DISPUTE_ID, status: "won" },
      ]);
      const alerts = changed();
      expect(new Set(alerts.map((a) => a.id)).size).toBe(1);
      expect(alerts[0]!.alert.note).toBe(
        "Lost on appeal after it was recorded won. Nothing is owed again; recover it by hand."
      );
    });
  });

  /** what the site has left of the gift: the newest event of each refund and
   * dispute states what it takes, or that it gives it back */
  const site_keeps = async (npo_id: number) => {
    const evs = (await events_of(db(), npo_id)).filter((e) => e.ref);
    const taken = new Map(
      evs.map((e) => [
        e.ref,
        ["dispute_won", "refund_failed"].includes(e.data.kind as string)
          ? 0
          : (e.data.amount as { gift: number }).gift,
      ])
    );
    return 9000 - [...taken.values()].reduce((sum, n) => sum + n, 0);
  };

  /** the channel and stage of a dispute opened at paypal and paid by a refund */
  const PAID_BY_REFUND = {
    dispute_channel: "INTERNAL",
    dispute_life_cycle_stage: "INQUIRY",
  };

  describe("a dispute on a partner's gift, paid by a refund", () => {
    /** the close paypal sends once `value` went back to the buyer, now: the
     * sweep tells the closes of the last 60 days only */
    const refunded_close = (charge: string, value: string) => {
      const amount = { currency_code: "USD", value };
      return resolved_ev(charge, "RESOLVED_BUYER_FAVOUR", {
        update_time: new Date().toISOString(),
        dispute_amount: amount,
        ...PAID_BY_REFUND,
        dispute_outcome: {
          outcome_code: "RESOLVED_BUYER_FAVOUR",
          outcome_reason: "SELLER_ISSUED_REFUND",
          amount_refunded: amount,
        },
      });
    };

    // paypal sends a refund, then closes the dispute for the buyer
    it.each([
      ["the refund first", ["refunded", "resolved"]],
      ["the close first", ["resolved", "refunded"]],
    ] as const)(
      "in full, %s: the site is told once that it closed with nothing moved, and the gift ends at zero",
      async (_, order) => {
        const { id, sttl_id, npo_id } = await paypal_gift();
        await seed_partner(db(), { npo_id, donation_id: id });
        const evs = {
          refunded: refunded_ev(sttl_id, "REF-1", "100.00", "100.00"),
          resolved: refunded_close(sttl_id, "100.00"),
        };
        await deliver(created_ev(sttl_id));
        for (const e of order) await deliver(evs[e]);

        await reconcile_events(db() as unknown as DbOrTx);
        await reconcile_events(db() as unknown as DbOrTx);

        const closes = (await events_of(db(), npo_id)).filter(
          (e) => e.type === "payment.dispute_closed"
        );
        expect(closes).toMatchObject([
          {
            ref: DISPUTE_ID,
            data: { kind: "nothing_moved", reason: "accepted" },
          },
        ]);
        expect(await site_keeps(npo_id)).toBe(0);
        expect((await donation_get(id))?.status).toBe("refunded_loss");
      }
    );

    // the buyer takes an offer of $40 back
    it.each([
      ["the refund first", ["created", "refunded", "resolved"]],
      ["the close first", ["created", "resolved", "refunded"]],
      ["the refund before the opening", ["refunded", "created", "resolved"]],
    ] as const)(
      "in part, %s: the gift stays settled with the refund's part owed, and the site keeps the rest",
      async (_, order) => {
        const { id, sttl_id, npo_id } = await paypal_gift();
        await seed_partner(db(), { npo_id, donation_id: id });
        const refunded = refunded_ev(sttl_id, "REF-1", "40.00", "40.00");
        const evs = {
          created: created_ev(sttl_id),
          refunded: {
            ...refunded,
            resource: {
              ...refunded.resource,
              create_time: "2026-10-02T12:00:00.000Z",
            },
          },
          resolved: refunded_close(sttl_id, "40.00"),
        };
        for (const e of order) await deliver(evs[e]);
        await reconcile_events(db() as unknown as DbOrTx);

        expect((await donation_get(id))?.status).toBe("settled");
        expect(await owed_rows()).toMatchObject([{ outstanding_usd: 37.28 }]);
        expect((await events_of(db(), npo_id)).at(-1)).toMatchObject({
          type: "payment.dispute_closed",
          data: { kind: "nothing_moved", reason: "accepted" },
        });
        expect(await site_keeps(npo_id)).toBe(5400);
      }
    );

    it("of what an earlier refund left, the close first: the refund that finishes the charge pays it, and the gift ends at zero", async () => {
      const { id, sttl_id, npo_id } = await paypal_gift();
      await seed_partner(db(), { npo_id, donation_id: id });
      await deliver(refunded_ev(sttl_id, "REF-40", "40.00", "40.00"));
      const rest = { currency_code: "USD", value: "60.00" };
      await deliver(
        created_ev(sttl_id, {
          create_time: new Date().toISOString(),
          dispute_amount: rest,
        })
      );
      await deliver(refunded_close(sttl_id, "60.00"));
      get_capture_mock.mockResolvedValue({
        ...capture_copy(),
        id: sttl_id,
        status: "REFUNDED",
      });

      await deliver(refunded_ev(sttl_id, "REF-60", "60.00", "100.00"));
      await reconcile_events(db() as unknown as DbOrTx);

      expect(await site_keeps(npo_id)).toBe(0);
      expect((await donation_get(id))?.status).toBe("refunded_loss");
    });

    it("in part on a grant not yet out, the close first: nothing is left owed", async () => {
      const { sttl_id } = await paypal_gift("pending");
      await deliver(created_ev(sttl_id));
      await deliver(refunded_close(sttl_id, "40.00"));
      const closed = await owed_rows();

      await deliver(refunded_ev(sttl_id, "REF-1", "40.00", "40.00"));

      expect(closed).toMatchObject([{ outstanding_usd: 37.28 }]);
      expect(await owed_rows()).toMatchObject([{ outstanding_usd: 0 }]);
    });

    it("a refund made before the dispute doesn't pay it", async () => {
      const { sttl_id } = await paypal_gift();
      const refunded = refunded_ev(sttl_id, "REF-40", "40.00", "40.00");
      await deliver({
        ...refunded,
        resource: {
          ...refunded.resource,
          create_time: "2026-09-20T12:00:00.000Z",
        },
      });
      await deliver(
        created_ev(sttl_id, {
          dispute_amount: { currency_code: "USD", value: "30.00" },
        })
      );

      await deliver(refunded_close(sttl_id, "30.00"));

      expect(await owed_rows()).toMatchObject([{ outstanding_usd: 65.24 }]);
    });

    it("a refund of more than the close gives back, then the chargeback of the rest: told under the dispute's id", async () => {
      const { id, sttl_id, npo_id } = await paypal_gift();
      await seed_partner(db(), { npo_id, donation_id: id });
      await deliver(created_ev(sttl_id));
      const refunded = refunded_ev(sttl_id, "REF-60", "60.00", "60.00");
      await deliver({
        ...refunded,
        resource: {
          ...refunded.resource,
          create_time: "2026-10-02T12:00:00.000Z",
        },
      });
      await deliver(refunded_close(sttl_id, "40.00"));
      get_capture_mock.mockResolvedValue({
        ...capture_copy(),
        id: sttl_id,
        status: "REFUNDED",
      });

      await deliver(chargeback_ev(sttl_id, "40.00"));

      expect((await events_of(db(), npo_id)).at(-1)).toMatchObject({
        ref: DISPUTE_ID,
        data: { kind: "dispute_lost" },
      });
      expect(await site_keeps(npo_id)).toBe(0);
      expect((await donation_get(id))?.status).toBe("refunded_loss");
    });
  });

  // paypal's sandbox sends no REVERSED for a chargeback the bank won
  describe("a bank's chargeback on a partner's gift, closed for the buyer", () => {
    /** the close as the sandbox sends it once the bank took `value` back, dated
     * now: the sweep tells the closes of the last 60 days only. the transaction
     * it names isn't a refund of the capture */
    const lost_close = (
      charge: string,
      value: string,
      outcome: Record<string, unknown> = {}
    ) => {
      const amount = { currency_code: "USD", value };
      return resolved_ev(charge, "RESOLVED_BUYER_FAVOUR", {
        update_time: new Date().toISOString(),
        dispute_amount: amount,
        dispute_outcome: {
          outcome_code: "RESOLVED_BUYER_FAVOUR",
          outcome_reason: "INELIGIBLE_SELLER_PROTECTION_POLICY",
          amount_refunded: amount,
          ...outcome,
        },
        money_movements: [
          {
            affected_party: "SELLER",
            type: "DEBIT",
            reason: "DISPUTE_SETTLEMENT",
            amount,
          },
        ],
        refund_details: {
          allowed_refund_amount: amount,
          transactions: [{ id: "TX-BANK-1", gross_amount: amount }],
        },
      });
    };
    const filed = (charge: string, value: string) =>
      created_ev(charge, {
        dispute_amount: { currency_code: "USD", value },
      });

    const partner_gift = async () => {
      const gift = await paypal_gift();
      await seed_partner(db(), {
        npo_id: gift.npo_id,
        donation_id: gift.id,
      });
      return gift;
    };

    /** every notice put on the queue, each as its dedupe id and title */
    const sent = () =>
      enqueue_mock.mock.calls
        .flat()
        .filter((m: any) => m.id === "fiat-notice")
        .map((m: any) => [m.payload.id, m.payload.alert.title]);
    const LOST_ID = `paypal-dispute-lost_${DISPUTE_ID}`;

    const closes_told = async (npo_id: number) =>
      (await events_of(db(), npo_id)).filter(
        (e) => e.type === "payment.dispute_closed"
      );

    const whole = {
      value: "100.00",
      status: "refunded_loss",
      owed: 93.2,
      kept: 0,
      notice: "Dispute lost, donation reversed · $100.00 to Save the Kids",
      // a reversal's notice id ends in how many of its dists failed
      notice_id: `${LOST_ID}_0`,
    };
    const part = {
      value: "40.00",
      status: "settled",
      owed: 37.28,
      kept: 5400,
      notice: "Lost dispute share recorded as owed · $40.00 to Save the Kids",
      notice_id: LOST_ID,
    };

    it.each([
      ["the whole charge, no REVERSED", whole, ["filed", "close"], ["close"]],
      [
        "the whole charge, filed after the close",
        whole,
        ["close", "filed"],
        ["close"],
      ],
      ["$40 of it, no REVERSED", part, ["filed", "close"], ["close"]],
      [
        "$40 of it, REVERSED before the close",
        part,
        ["filed", "reversed", "close"],
        ["reversed"],
      ],
      // the close sent again repeats its notice under the same id
      [
        "$40 of it, REVERSED after the close, twice, then the close again",
        part,
        ["filed", "close", "reversed", "reversed", "close"],
        ["close", "close"],
      ],
      ["$40 of it, filed after the close", part, ["close", "filed"], ["close"]],
      [
        "$40 of it, REVERSED before the close, never filed",
        part,
        ["reversed", "close"],
        ["reversed"],
      ],
    ] as const)(
      "%s: taken back once, and the site and ops are told of one loss",
      async (_, want, order, told_by) => {
        const { id, sttl_id, npo_id } = await partner_gift();
        const evs = {
          filed: filed(sttl_id, want.value),
          reversed: chargeback_ev(sttl_id, want.value),
          close: lost_close(sttl_id, want.value),
        };
        const notice_ids = {
          reversed: `paypal-reversal_${evs.reversed.id}`,
          close: want.notice_id,
        };

        for (const e of order) {
          const res = await deliver(evs[e]);
          expect(res.status).toBe(200);
          // drops the filing's own notice; one filed after the close posts none
          if (e === "filed" && order[0] === "filed") enqueue_mock.mockClear();
        }
        await reconcile_events(db() as unknown as DbOrTx);

        expect((await donation_get(id))?.status).toBe(want.status);
        expect(await owed_rows()).toMatchObject([
          { npo_id, outstanding_usd: want.owed },
        ]);
        expect(await closes_told(npo_id)).toMatchObject([
          { data: { kind: "dispute_lost" } },
        ]);
        expect(await site_keeps(npo_id)).toBe(want.kept);
        expect(sent()).toEqual(
          told_by.map((e) => [notice_ids[e], want.notice])
        );
        expect(await disputes_of(db(), id)).toMatchObject([
          { id: DISPUTE_ID, status: "lost" },
        ]);
      }
    );

    it("tells ops the dispute, the charge and what the nonprofit owes", async () => {
      const { id, sttl_id, npo_id } = await partner_gift();
      await deliver(filed(sttl_id, "40.00"));
      enqueue_mock.mockClear();

      await deliver(lost_close(sttl_id, "40.00"));

      const [alert, ...rest] = notices();
      expect(rest).toEqual([]);
      expect(alert.fields).toEqual(
        expect.arrayContaining([
          ...names_parties(npo_id),
          expect.objectContaining({ name: "Disputed", value: "$40.00" }),
        ])
      );
      expect(alert.table.rows[0]).toEqual([
        `Save the Kids (#${npo_id})`,
        "36.00",
        "1.28",
        "0.00",
        "37.28",
      ]);
      expect(alert.context[0]).toContain(
        `donation ${id} · dispute ${DISPUTE_ID} · charge ${sttl_id}`
      );
      expect(JSON.stringify(alert)).not.toContain("Bea Buyer");
    });

    it("cut to what the bank gave back, credits the rest of what the filing recorded", async () => {
      const { id, sttl_id, npo_id } = await partner_gift();
      await deliver(filed(sttl_id, "100.00"));

      await deliver(lost_close(sttl_id, "40.00"));

      expect((await donation_get(id))?.status).toBe("settled");
      expect(await owed_rows()).toMatchObject([{ outstanding_usd: 37.28 }]);
      expect(await site_keeps(npo_id)).toBe(5400);
    });

    it("of the $60 an earlier refund left, reverses the gift", async () => {
      const { id, sttl_id, npo_id } = await partner_gift();
      await deliver(refunded_ev(sttl_id, "REF-40", "40.00", "40.00"));
      await deliver(filed(sttl_id, "60.00"));

      await deliver(lost_close(sttl_id, "60.00"));

      expect((await donation_get(id))?.status).toBe("refunded_loss");
      expect(await owed_rows()).toMatchObject([{ outstanding_usd: 93.2 }]);
      expect(await site_keeps(npo_id)).toBe(0);
    });

    it("on a gift already refunded in full, changes nothing", async () => {
      const { id, sttl_id, npo_id } = await partner_gift();
      get_capture_mock.mockResolvedValue({
        ...capture_copy(),
        id: sttl_id,
        status: "REFUNDED",
      });
      await deliver(refunded_ev(sttl_id, "REF-1", "100.00", "100.00"));
      await deliver(filed(sttl_id, "100.00"));
      await reconcile_events(db() as unknown as DbOrTx);
      const before = {
        status: (await donation_get(id))?.status,
        owed: await owed_rows(),
        told: await events_of(db(), npo_id),
      };
      enqueue_mock.mockClear();

      const res = await deliver(lost_close(sttl_id, "100.00"));
      await reconcile_events(db() as unknown as DbOrTx);

      expect(res.status).toBe(200);
      expect({
        status: (await donation_get(id))?.status,
        owed: await owed_rows(),
        told: await events_of(db(), npo_id),
      }).toEqual(before);
      expect(before.status).toBe("refunded_loss");
      expect(notices()).toEqual([]);
    });

    /** a refund made while the dispute was open */
    const refunded_since = (charge: string, value: string) => {
      const ev = refunded_ev(charge, "REF-1", value, value);
      return {
        ...ev,
        resource: { ...ev.resource, create_time: "2026-10-02T12:00:00.000Z" },
      };
    };

    // in case paypal pays a chargeback by a refund. a close whose reason names
    // no refund is paid by one already on record
    it.each([
      ["the refund first", ["refunded", "close"], {}],
      [
        "the close first",
        ["close", "refunded"],
        { outcome_reason: "SELLER_ISSUED_REFUND" },
      ],
    ] as const)(
      "paid by a refund, %s: owed once, and the site is told nothing moved",
      async (_, order, outcome) => {
        const { id, sttl_id, npo_id } = await partner_gift();
        await deliver(filed(sttl_id, "40.00"));
        const evs = {
          refunded: refunded_since(sttl_id, "40.00"),
          close: lost_close(sttl_id, "40.00", outcome),
        };

        for (const e of order) await deliver(evs[e]);
        await reconcile_events(db() as unknown as DbOrTx);

        expect((await donation_get(id))?.status).toBe("settled");
        expect(await owed_rows()).toMatchObject([{ outstanding_usd: 37.28 }]);
        expect(await closes_told(npo_id)).toMatchObject([
          { data: { kind: "nothing_moved", reason: "accepted" } },
        ]);
        expect(await site_keeps(npo_id)).toBe(5400);
      }
    );

    it("paid by a refund and never filed: owed once, and ops are told only of the refund", async () => {
      const { id, sttl_id } = await partner_gift();
      await deliver(refunded_since(sttl_id, "40.00"));
      enqueue_mock.mockClear();

      await deliver(lost_close(sttl_id, "40.00"));

      expect((await donation_get(id))?.status).toBe("settled");
      expect(await owed_rows()).toMatchObject([{ outstanding_usd: 37.28 }]);
      expect(sent()).toEqual([]);
    });

    it("whose reversal is incomplete asks for the close again, which finishes it", async () => {
      const { id, sttl_id } = await partner_gift();
      await deliver(filed(sttl_id, "100.00"));
      enqueue_mock.mockClear();
      reverse_charge_mock.mockResolvedValueOnce({
        status: "failed",
        reason: "incomplete",
        dists: 1,
        applied: 0,
        failures: ["dist x: db timeout"],
      });

      const first = await deliver(lost_close(sttl_id, "100.00"));
      const status = (await donation_get(id))?.status;
      const again = await deliver(lost_close(sttl_id, "100.00"));

      expect([first.status, again.status]).toEqual([503, 200]);
      expect(status).toBe("settled");
      expect((await donation_get(id))?.status).toBe("refunded_loss");
      expect(sent()).toEqual([[whole.notice_id, whole.notice]]);
    });

    it("whose notice was lost posts it on the close's redelivery, and owes once", async () => {
      const { sttl_id } = await partner_gift();
      await deliver(filed(sttl_id, "40.00"));
      enqueue_mock.mockClear();
      enqueue_mock.mockImplementation(async (m: any) => {
        if (m.id === "fiat-notice") throw new Error("queue down");
      });

      await expect(deliver(lost_close(sttl_id, "40.00"))).rejects.toThrow(
        "queue down"
      );
      enqueue_mock.mockReset();
      await deliver(lost_close(sttl_id, "40.00"));

      expect(sent()).toEqual([[part.notice_id, part.notice]]);
      expect(await owed_rows()).toMatchObject([{ outstanding_usd: 37.28 }]);
    });

    it("a REVERSED of another size after the close: the close stands, for the site too, and the difference is reported", async () => {
      const { sttl_id, npo_id } = await partner_gift();
      await deliver(filed(sttl_id, "40.00"));
      await deliver(lost_close(sttl_id, "40.00"));
      enqueue_mock.mockClear();
      report_error_mock.mockClear();

      const res = await deliver(chargeback_ev(sttl_id, "30.00"));

      expect(res.status).toBe(200);
      expect(await owed_rows()).toMatchObject([
        { npo_id, outstanding_usd: 37.28 },
      ]);
      expect(await site_keeps(npo_id)).toBe(5400);
      expect(sent()).toEqual([]);
      expect(report_error_mock).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          message: "[takes] chargeback differs from its close",
        }),
        expect.objectContaining({ share: 0.3, closed_share: 0.4 })
      );
    });

    it("a late REVERSED isn't counted against a second dispute of the same size, still open, so the gift stays settled", async () => {
      const { id, sttl_id } = await partner_gift();
      await deliver(filed(sttl_id, "50.00"));
      await deliver(lost_close(sttl_id, "50.00"));
      await deliver(
        created_ev(sttl_id, {
          dispute_id: "PP-D000-000-002",
          dispute_amount: { currency_code: "USD", value: "50.00" },
        })
      );

      await deliver(chargeback_ev(sttl_id, "50.00"));

      expect((await donation_get(id))?.status).toBe("settled");
    });
  });

  // an accepted claim is paid through a refund, which is its own take
  it("resolved ACCEPTED, records the dispute accepted and credits its part back for the refund that pays it to record again", async () => {
    const { id, sttl_id } = await paypal_gift();
    await deliver(created_ev(sttl_id));
    const owed = await owed_rows();
    enqueue_mock.mockClear();

    const res = await deliver(resolved_ev(sttl_id, "ACCEPTED"));

    expect(res.status).toBe(200);
    expect(await disputes_of(db(), id)).toMatchObject([
      {
        id: DISPUTE_ID,
        status: "accepted",
        closed_at: "2026-11-01T12:00:00.000Z",
      },
    ]);
    expect(await owed_rows()).toMatchObject([
      { received_usd: 90, outstanding_usd: 0 },
    ]);
    expect(notices()).toEqual([]);

    get_capture_mock.mockResolvedValue({
      ...capture_copy(),
      id: sttl_id,
      status: "REFUNDED",
    });
    await deliver(refunded_ev(sttl_id, "REF-ACC", "100.00", "100.00"));

    // the credit back stays on the row, so its figures carry it twice
    expect(await owed_rows()).toMatchObject(
      owed.map(({ outstanding_usd }) => ({ outstanding_usd }))
    );
    expect((await donation_get(id))?.status).toBe("refunded_loss");
  });
});

describe("signing certificate dates on workerd", () => {
  const cert = {
    validFrom: "Dec  1 00:00:00 2026 GMT",
    validTo: "Dec 31 23:59:59 2026 GMT",
  };
  const start = Date.UTC(2026, 11, 1);
  const end = Date.UTC(2026, 11, 31, 23, 59, 59);

  it("accepts only the inclusive validity interval using GMT strings", () => {
    expect(is_current(cert, start - 1)).toBe(false);
    expect(is_current(cert, start)).toBe(true);
    expect(is_current(cert, start + 1)).toBe(true);
    expect(is_current(cert, end)).toBe(true);
    expect(is_current(cert, end + 1)).toBe(false);
  });

  it("rejects an unreadable bound", () => {
    expect(is_current({ ...cert, validFrom: "" }, start)).toBe(false);
    expect(is_current({ ...cert, validTo: "invalid" }, start)).toBe(false);
  });
});

// the route caches each cert by url for the life of the module, so a case that
// needs the download to run takes a url no other case has fetched
describe("signature verification", () => {
  it("reports paypal's cert host erroring as degraded, naming the delivery, then settles the redelivery", async () => {
    await seed_donation();
    const ev = { ...capture_ev(), id: "WH-5XX" };
    const cert_url = { "paypal-cert-url": `${CERT_URL}-5xx` };
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response("unavailable", { status: 503 })
    );

    const down = await deliver(ev, cert_url);

    expect(down.status).toBe(503);
    expect(await down.text()).toBe("signature unverifiable");
    expect(report_error_mock).not.toHaveBeenCalled();
    expect(report_degraded_mock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        name: "CertHostUnreachable",
        message:
          "[paypal webhook] cert host api.sandbox.paypal.com answered 503",
      }),
      {
        unverified: {
          transmission_id: "t-1",
          event_id: "WH-5XX",
          event_type: "PAYMENT.CAPTURE.COMPLETED",
          cert_host: "api.sandbox.paypal.com",
        },
      }
    );
    expect(await settlements()).toHaveLength(0);

    const redelivered = await deliver(ev, cert_url);

    expect(redelivered.status).toBe(200);
    expect(await settlements()).toHaveLength(1);
  });

  it("reports paypal's cert host rate-limiting as degraded, and asks for redelivery", async () => {
    await seed_donation();
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response("slow down", { status: 429 })
    );

    const res = await deliver(capture_ev(), {
      "paypal-cert-url": `${CERT_URL}-429`,
    });

    expect(res.status).toBe(503);
    expect(report_error_mock).not.toHaveBeenCalled();
    expect(report_degraded_mock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        name: "CertHostUnreachable",
        message:
          "[paypal webhook] cert host api.sandbox.paypal.com answered 429",
      }),
      { unverified: expect.objectContaining({ transmission_id: "t-1" }) }
    );
  });

  // a 4xx is not the host shedding load, so it is triaged as a bug; the 503
  // holds the event while someone looks
  it("reports a 4xx from paypal's cert host to sentry as a bug, naming the status and host, and asks for redelivery", async () => {
    await seed_donation();
    report_error_mock.mockImplementationOnce(real_report_error);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response("<html>cert body</html>", { status: 404 })
    );

    const res = await deliver(capture_ev(), {
      "paypal-cert-url": `${CERT_URL}-404`,
    });

    expect(res.status).toBe(503);
    expect(report_degraded_mock).not.toHaveBeenCalled();
    expect(sentry_capture_mock).toHaveBeenCalledOnce();
    const [reported, hint] = sentry_capture_mock.mock.calls[0]!;
    expect(hint).toMatchObject({
      level: "error",
      tags: { report: "bug" },
      extra: {
        unverified: expect.objectContaining({ transmission_id: "t-1" }),
      },
    });
    expect(reported).toBeInstanceOf(Error);
    expect(reported.message).toMatch(/404/);
    expect(reported.message).toContain("api.sandbox.paypal.com");
    expect(reported.message).not.toContain("/v1/notifications/certs/");
    expect(reported.message).not.toContain("cert body");
    expect(await settlements()).toHaveLength(0);
  });

  it("does not follow a redirect off paypal's cert url, reports it as a bug, and asks for redelivery", async () => {
    await seed_donation();
    // a followed redirect lands on IMPOSTOR's cert
    vi.mocked(fetch).mockImplementationOnce(async (_, init) => {
      if (init?.redirect === "manual")
        return new Response(null, {
          status: 302,
          headers: { location: IMPOSTOR_CERT_URL },
        });
      if (init?.redirect === "error")
        throw new TypeError("fetch failed", {
          cause: new Error("unexpected redirect"),
        });
      return new Response(IMPOSTOR.pem);
    });

    const res = await deliver(
      capture_ev(),
      { "paypal-cert-url": `${CERT_URL}-redirect` },
      IMPOSTOR
    );

    expect(res.status).toBe(503);
    expect(report_degraded_mock).not.toHaveBeenCalled();
    expect(report_error_mock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message:
          "[paypal webhook] cert host api.sandbox.paypal.com answered 302",
      }),
      { unverified: expect.objectContaining({ transmission_id: "t-1" }) }
    );
    expect(await settlements()).toHaveLength(0);
    expect(enqueue_mock).not.toHaveBeenCalled();
  });

  it("reports a cert download that fails on the network as degraded, naming the delivery as unverified, and asks for redelivery", async () => {
    await seed_donation();
    const network = new TypeError("fetch failed");
    vi.mocked(fetch).mockRejectedValueOnce(network);

    const res = await deliver(
      { ...capture_ev(), id: "WH-UNREACHABLE" },
      {
        "paypal-cert-url": `${CERT_URL}-unreachable`,
        "paypal-transmission-id": "t-unreachable",
      }
    );

    expect(res.status).toBe(503);
    expect(await res.text()).toBe("signature unverifiable");
    expect(report_error_mock).not.toHaveBeenCalled();
    expect(report_degraded_mock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message:
          "[paypal webhook] cert host api.sandbox.paypal.com unreachable",
        cause: network,
      }),
      {
        unverified: {
          transmission_id: "t-unreachable",
          event_id: "WH-UNREACHABLE",
          event_type: "PAYMENT.CAPTURE.COMPLETED",
          cert_host: "api.sandbox.paypal.com",
        },
      }
    );
    expect(await settlements()).toHaveLength(0);
  });

  // the fetch's timeout signal also covers the body stream, so a host that
  // sends headers and stalls times out in the read
  it.each([
    ["connecting", (timeout: DOMException) => Promise.reject(timeout)],
    [
      "reading the body",
      async (timeout: DOMException) =>
        new Response(new ReadableStream({ start: (c) => c.error(timeout) })),
    ],
  ])(
    "reports paypal's cert host timing out while %s as degraded, and asks for redelivery",
    async (when, respond) => {
      await seed_donation();
      const timeout = new DOMException(
        "The operation was aborted due to timeout",
        "TimeoutError"
      );
      vi.mocked(fetch).mockImplementationOnce(() => respond(timeout));

      const res = await deliver(capture_ev(), {
        "paypal-cert-url": `${CERT_URL}-timeout-${when.replaceAll(" ", "-")}`,
      });

      expect(res.status).toBe(503);
      expect(report_error_mock).not.toHaveBeenCalled();
      expect(report_degraded_mock).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          name: "CertHostUnreachable",
          message:
            "[paypal webhook] cert host api.sandbox.paypal.com unreachable",
          cause: timeout,
        }),
        { unverified: expect.objectContaining({ transmission_id: "t-1" }) }
      );
      expect(await settlements()).toHaveLength(0);
    }
  );

  it("reports a cert outage on a body that does not parse as degraded, naming the transmission", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response("unavailable", { status: 502 })
    );

    const res = await deliver("{not json", {
      "paypal-cert-url": `${CERT_URL}-garbled-body`,
      "paypal-transmission-id": "t-garbled",
    });

    expect(res.status).toBe(503);
    expect(await res.text()).toBe("signature unverifiable");
    expect(report_error_mock).not.toHaveBeenCalled();
    expect(report_degraded_mock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message:
          "[paypal webhook] cert host api.sandbox.paypal.com answered 502",
      }),
      {
        unverified: {
          transmission_id: "t-garbled",
          event_id: null,
          event_type: null,
          cert_host: "api.sandbox.paypal.com",
        },
      }
    );
  });

  it("rejects a cert hosted off paypal without fetching it, even when it verifies", async () => {
    await seed_donation();

    const res = await deliver(
      capture_ev(),
      { "paypal-cert-url": IMPOSTOR_CERT_URL },
      IMPOSTOR
    );

    expect(fetch).not.toHaveBeenCalled();
    expect(res.status).toBe(201);
    expect(await res.text()).toBe("invalid signature");
    expect(report_error_mock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: "[paypal webhook] cert url is not paypal's",
      }),
      {
        unverified: {
          transmission_id: "t-1",
          event_id: CAPTURE_EV_ID,
          event_type: "PAYMENT.CAPTURE.COMPLETED",
          cert_host: "attacker.example",
        },
      }
    );
    expect(await settlements()).toHaveLength(0);
    expect(enqueue_mock).not.toHaveBeenCalled();
  });

  it.each([
    [
      "over http",
      "http://api.sandbox.paypal.com/v1/notifications/certs/CERT-1",
      "api.sandbox.paypal.com",
    ],
    [
      "off the certs path",
      "https://api.sandbox.paypal.com/v1/uploads/cert.pem",
      "api.sandbox.paypal.com",
    ],
    [
      "climbing out of the certs path",
      "https://api.sandbox.paypal.com/v1/notifications/certs/../../uploads/c",
      "api.sandbox.paypal.com",
    ],
    [
      "on live's host from sandbox",
      "https://api.paypal.com/v1/notifications/certs/CERT-1",
      "api.paypal.com",
    ],
    [
      "on the rest client's api-m host",
      "https://api-m.sandbox.paypal.com/v1/notifications/certs/CERT-1",
      "api-m.sandbox.paypal.com",
    ],
    [
      "on a non-default port",
      "https://api.sandbox.paypal.com:8443/v1/notifications/certs/CERT-1",
      "api.sandbox.paypal.com:8443",
    ],
    [
      "carrying credentials",
      "https://user:pass@api.sandbox.paypal.com/v1/notifications/certs/CERT-1",
      "api.sandbox.paypal.com",
    ],
    [
      "carrying only a password",
      "https://:pass@api.sandbox.paypal.com/v1/notifications/certs/CERT-1",
      "api.sandbox.paypal.com",
    ],
    [
      "carrying a query",
      "https://api.sandbox.paypal.com/v1/notifications/certs/CERT-1?x=1",
      "api.sandbox.paypal.com",
    ],
    [
      "carrying a fragment",
      "https://api.sandbox.paypal.com/v1/notifications/certs/CERT-1#f",
      "api.sandbox.paypal.com",
    ],
    ["that does not parse", "not a url", null],
  ])(
    "rejects a cert url %s without fetching it",
    async (_, cert_url, cert_host) => {
      await seed_donation();

      const res = await deliver(capture_ev(), { "paypal-cert-url": cert_url });

      expect(fetch).not.toHaveBeenCalled();
      expect(res.status).toBe(201);
      expect(await res.text()).toBe("invalid signature");
      expect(report_error_mock).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          message: "[paypal webhook] cert url is not paypal's",
        }),
        {
          unverified: {
            transmission_id: "t-1",
            event_id: CAPTURE_EV_ID,
            event_type: "PAYMENT.CAPTURE.COMPLETED",
            cert_host,
          },
        }
      );
      expect(await settlements()).toHaveLength(0);
    }
  );

  it("asks for redelivery, reporting once, while PAYPAL_API_URL maps to no cert host", async () => {
    await seed_donation();
    const configured = paypal_env.api_url;
    paypal_env.api_url = "https://api.example.com";
    vi.resetModules();
    const { action: misconfigured } = await import("./route");
    paypal_env.api_url = configured;

    const res = await deliver(capture_ev(), {}, PAYPAL, misconfigured);

    expect(fetch).not.toHaveBeenCalled();
    expect(res.status).toBe(503);
    expect(report_error_mock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: "[paypal webhook] cert host is not configured",
      }),
      { api_host: "api.example.com" }
    );
    expect(await settlements()).toHaveLength(0);
  });

  // a 200 that isn't a cert is not the host shedding load: triaged as a bug
  it("reports paypal's cert url answering 200 with no certificate as a bug, asks for redelivery, and caches nothing", async () => {
    await seed_donation();
    const cert_url = `${CERT_URL}-not-a-cert`;
    vi.mocked(fetch).mockResolvedValueOnce(new Response("<html>ok</html>"));

    const garbled = await deliver(capture_ev(), {
      "paypal-cert-url": cert_url,
    });

    expect(garbled.status).toBe(503);
    expect(report_degraded_mock).not.toHaveBeenCalled();
    expect(report_error_mock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ code: "ERR_OSSL_PEM_NO_START_LINE" }),
      { unverified: expect.objectContaining({ transmission_id: "t-1" }) }
    );
    expect(await settlements()).toHaveLength(0);

    const redelivered = await deliver(capture_ev(), {
      "paypal-cert-url": cert_url,
    });

    expect(redelivered.status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(vi.mocked(fetch).mock.calls.map(([u]) => String(u))).toEqual([
      cert_url,
      cert_url,
    ]);
    expect(await settlements()).toHaveLength(1);
  });

  it("reports paypal's cert url serving a cert not issued to paypal's signer as a bug, naming the delivery, and asks for redelivery", async () => {
    await seed_donation();
    const cert_url = `${CERT_URL}-stranger`;
    vi.mocked(fetch).mockResolvedValueOnce(new Response(STRANGER.pem));

    const res = await deliver(
      { ...capture_ev(), id: "WH-STRANGER" },
      { "paypal-cert-url": cert_url },
      STRANGER
    );

    expect(res.status).toBe(503);
    expect(await res.text()).toBe("signature unverifiable");
    expect(report_degraded_mock).not.toHaveBeenCalled();
    expect(report_error_mock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: "[paypal webhook] cert is not paypal's signing cert",
      }),
      {
        unverified: {
          transmission_id: "t-1",
          event_id: "WH-STRANGER",
          event_type: "PAYMENT.CAPTURE.COMPLETED",
          cert_host: "api.sandbox.paypal.com",
        },
      }
    );
    expect(await settlements()).toHaveLength(0);
  });

  it("asks for redelivery once paypal's cert has expired, cached or not", async () => {
    await seed_donation();
    // prime the cache with the cert while it is current
    await deliver({ event_type: "PING" });
    // the test certs are issued for 2 days
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 3 * 24 * 60 * 60 * 1000);

    try {
      const res = await deliver(capture_ev());

      expect(res.status).toBe(503);
      expect(report_error_mock).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          message: "[paypal webhook] paypal's signing cert is not current",
        }),
        { unverified: expect.objectContaining({ transmission_id: "t-1" }) }
      );
      expect(await settlements()).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks for redelivery and reports when verifying throws rather than fails", async () => {
    await seed_donation();
    vi.mocked(fetch).mockResolvedValueOnce(new Response(ED25519.pem));

    const res = await deliver(capture_ev(), {
      "paypal-cert-url": `${CERT_URL}-ed25519`,
    });

    expect(res.status).toBe(503);
    expect(report_error_mock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ code: "ERR_CRYPTO_UNSUPPORTED_OPERATION" }),
      { unverified: expect.objectContaining({ transmission_id: "t-1" }) }
    );
    expect(await settlements()).toHaveLength(0);
  });

  // a redelivery repeats the same headers and signature, so neither case below
  // can come right on retry
  it("acknowledges and reports a delivery whose signature does not verify", async () => {
    await seed_donation();

    const res = await deliver({ ...capture_ev(), id: "WH-BAD" }, {}, STRANGER);

    expect(res.status).toBe(201);
    expect(await res.text()).toBe("invalid signature");
    // were the fault ours (a wrong PAYPAL_WEBHOOK_ID), every event lands here
    expect(report_error_mock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: "[paypal webhook] signature does not verify",
      }),
      {
        unverified: {
          transmission_id: "t-1",
          event_id: "WH-BAD",
          event_type: "PAYMENT.CAPTURE.COMPLETED",
          cert_host: "api.sandbox.paypal.com",
        },
      }
    );
    expect(await settlements()).toHaveLength(0);
  });

  it("cuts each unverified id it reports to 128 characters", async () => {
    const long = (c: string) => c.repeat(4096);

    await deliver(
      { id: long("e"), event_type: long("y") },
      { "paypal-transmission-id": long("t") },
      STRANGER
    );

    expect(report_error_mock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: "[paypal webhook] signature does not verify",
      }),
      {
        unverified: {
          transmission_id: "t".repeat(128),
          event_id: "e".repeat(128),
          event_type: "y".repeat(128),
          cert_host: "api.sandbox.paypal.com",
        },
      }
    );
  });

  it("acknowledges a delivery missing a signature header, unreported", async () => {
    await seed_donation();

    const res = await deliver(capture_ev(), {
      "paypal-transmission-sig": null,
    });

    expect(res.status).toBe(201);
    expect(await res.text()).toBe("missing paypal-transmission-sig");
    expect(report_error_mock).not.toHaveBeenCalled();
    expect(await settlements()).toHaveLength(0);
  });
});

// a non-2xx buys up to 25 redeliveries over 3 days; a payload missing what the
// route needs arrives identical every time, so it is reported and acknowledged
describe("an event no redelivery can route", () => {
  it("acknowledges and reports a capture with no donation id", async () => {
    await seed_donation();
    const { custom_id: _, ...resource } = capture_copy();

    const res = await deliver_capture(resource);

    expect(res.status).toBe(200);
    expect(await res.text()).toMatch(/^not routable: /);
    expect(report_error_mock).toHaveBeenCalledOnce();
    expect(await settlements()).toHaveLength(0);
  });

  it("acknowledges and reports a capture with no gross amount", async () => {
    await seed_donation();
    const resource = {
      ...capture_copy(),
      seller_receivable_breakdown: {
        net_amount: { value: "96.5", currency_code: "USD" },
        paypal_fee: { value: "3.5", currency_code: "USD" },
      },
    };

    const res = await deliver_capture(resource);

    expect(res.status).toBe(200);
    expect(await res.text()).toMatch(/^not routable: /);
    expect(report_error_mock).toHaveBeenCalledOnce();
    expect(await settlements()).toHaveLength(0);
  });

  it("acknowledges and reports a capture with no net and a platform fee in another currency", async () => {
    await seed_donation();
    const resource = {
      ...capture_copy(),
      seller_receivable_breakdown: {
        gross_amount: { value: "100", currency_code: "USD" },
        paypal_fee: { value: "3.5", currency_code: "USD" },
        platform_fees: [{ amount: { value: "2", currency_code: "EUR" } }],
      },
    };

    const res = await deliver_capture(resource);

    expect(res.status).toBe(200);
    expect(await res.text()).toMatch(/^not routable: /);
    expect(report_error_mock).toHaveBeenCalledOnce();
    expect(await settlements()).toHaveLength(0);
  });

  it("acknowledges and reports an approved order with no donation id", async () => {
    await seed_donation();

    const res = await deliver({
      event_type: "CHECKOUT.ORDER.APPROVED",
      resource: {
        id: "ORDER-1",
        payment_source: { paypal: { email_address: "payer@test.com" } },
        purchase_units: [{}],
      },
    });

    expect(res.status).toBe(200);
    expect(await res.text()).toMatch(/^not routable: /);
    expect(report_error_mock).toHaveBeenCalledOnce();
    expect((await donation_get(ORDER_ID))!.from_email).toBe("donor@test.com");
  });

  it("acknowledges and reports an activated subscription with no donation id", async () => {
    await seed_donation({ frequency: "monthly" });

    const res = await deliver({
      event_type: "BILLING.SUBSCRIPTION.ACTIVATED",
      resource: {
        id: SUBS_ID,
        plan_id: "P-1",
        subscriber: { email_address: "subscriber@test.com" },
        billing_info: { next_billing_time: "2026-02-01T00:00:00.000Z" },
      },
    });

    expect(res.status).toBe(200);
    expect(await res.text()).toMatch(/^not routable: /);
    expect(report_error_mock).toHaveBeenCalledOnce();
    expect(await db().select().from(subscriptions)).toHaveLength(0);
  });

  it("acknowledges and reports a sale with no subscription id", async () => {
    await seed_donation({ frequency: "monthly" });
    const { billing_agreement_id: _, ...copy } = sale_copy();
    get_sale_mock.mockResolvedValue(copy);
    const { billing_agreement_id: __, ...resource } = sale_ev().resource;

    const res = await deliver({ ...sale_ev(), resource });

    expect(res.status).toBe(200);
    expect(await res.text()).toMatch(/^not routable: /);
    expect(report_error_mock).toHaveBeenCalledOnce();
    expect(await settlements()).toHaveLength(0);
  });

  it("asks for redelivery of a capture whose donation row is not there yet", async () => {
    const res = await deliver(capture_ev());

    expect(res.ok).toBe(false);
    expect(await settlements()).toHaveLength(0);
  });
});

describe("logging", () => {
  const DONOR = {
    email: "payer-pii@example.com",
    given_name: "Janepii",
    surname: "Payerpii",
    line_1: "742 Piistreet Ave",
  };
  const donor_name = { given_name: DONOR.given_name, surname: DONOR.surname };
  const donor_address = {
    address_line_1: DONOR.line_1,
    admin_area_2: "Springfield",
    postal_code: "12345",
    country_code: "US",
  };
  const CONSOLE_METHODS = ["log", "info", "warn", "error", "debug"] as const;

  let spies: { mock: { calls: unknown[][] } }[];
  beforeEach(() => {
    spies = CONSOLE_METHODS.map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {})
    );
  });

  /** every console call's and report's arguments, deeply rendered — inspect
   * reaches an Error's message, cause and own props where JSON drops them */
  const logged_text = () =>
    [...spies, report_error_mock, report_degraded_mock]
      .flatMap((s) => s.mock.calls.flat())
      .map((a) => (typeof a === "string" ? a : inspect(a, { depth: null })))
      .join("\n");

  const expect_no_donor_pii = () => {
    const text = logged_text();
    expect(text).not.toBe("");
    for (const v of Object.values(DONOR)) expect(text).not.toContain(v);
  };

  it("keeps the payer out of the log of an approved order", async () => {
    await seed_donation();

    const res = await deliver({
      id: "WH-1",
      event_type: "CHECKOUT.ORDER.APPROVED",
      resource: {
        id: "ORDER-1",
        payment_source: {
          paypal: {
            email_address: DONOR.email,
            name: donor_name,
            address: donor_address,
          },
        },
        purchase_units: [{ custom_id: ORDER_ID }],
      },
    });

    expect(res.status).toBe(200);
    expect_no_donor_pii();
  });

  it("keeps the payer out of the log of a completed capture", async () => {
    await seed_donation();
    get_order_mock.mockResolvedValue({
      id: "ORDER-1",
      payment_source: {
        paypal: {
          email_address: DONOR.email,
          name: donor_name,
          address: donor_address,
        },
      },
    });
    get_capture_mock.mockResolvedValue({
      ...capture_copy(),
      supplementary_data: { related_ids: { order_id: "ORDER-1" } },
    });

    const res = await deliver({ ...capture_ev(), id: "WH-4" });

    expect(res.status).toBe(200);
    expect(get_order_mock).toHaveBeenCalledWith("ORDER-1");
    expect((await donation_get(ORDER_ID))!.from_email).toBe(DONOR.email);
    expect_no_donor_pii();
  });

  it("keeps the subscriber out of the log of an activated subscription", async () => {
    await seed_donation({ frequency: "monthly" });

    const res = await deliver({
      id: "WH-3",
      event_type: "BILLING.SUBSCRIPTION.ACTIVATED",
      resource: {
        id: SUBS_ID,
        plan_id: "P-1",
        custom_id: ORDER_ID,
        subscriber: {
          email_address: DONOR.email,
          name: donor_name,
          shipping_address: { address: donor_address },
        },
        billing_info: { next_billing_time: "2026-02-01T00:00:00.000Z" },
      },
    });

    expect(res.status).toBe(200);
    expect_no_donor_pii();
  });

  const payer_capture_ev = () => {
    const ev = capture_ev();
    return {
      ...ev,
      id: "WH-5",
      resource: {
        ...ev.resource,
        payer: {
          email_address: DONOR.email,
          name: donor_name,
          address: donor_address,
        },
      },
    };
  };

  it("keeps the payer out of the report of a delivery whose signature does not verify", async () => {
    const res = await deliver(payer_capture_ev(), {}, STRANGER);

    expect(res.status).toBe(201);
    expect(report_error_mock).toHaveBeenCalledOnce();
    expect_no_donor_pii();
  });

  it("keeps the payer out of the report of a cert outage", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response("unavailable", { status: 503 })
    );

    const res = await deliver(payer_capture_ev(), {
      "paypal-cert-url": `${CERT_URL}-pii-outage`,
    });

    expect(res.status).toBe(503);
    expect(report_degraded_mock).toHaveBeenCalledOnce();
    expect_no_donor_pii();
  });

  it("keeps the payer out of the log of an unhandled event", async () => {
    const res = await deliver({
      id: "WH-2",
      event_type: "PAYMENT.AUTHORIZATION.CREATED",
      resource: {
        id: "REFUND-1",
        payer: {
          email_address: DONOR.email,
          name: donor_name,
          address: donor_address,
        },
      },
    });

    expect(res.status).toBe(201);
    expect(await res.text()).toContain("event type not handled");
    expect_no_donor_pii();
  });
});

describe("donor address preservation on PayPal webhooks", () => {
  const typed_addr = {
    from_addr_street: "123 Main St, Apt 4",
    from_addr_city: "Austin",
    from_addr_state: "TX",
    from_addr_zip_code: "78701",
    from_addr_country: "United States",
  };
  const paypal_addr = {
    address_line_1: "99 Old Rd",
    admin_area_2: "Boston",
    admin_area_1: "MA",
    postal_code: "02101",
    country_code: "US",
  };

  it("keeps a donor-typed address across order approval and capture settlement", async () => {
    await seed_donation({
      from_email: "donor@example.org",
      ...typed_addr,
    });
    get_capture_mock.mockResolvedValue({
      ...capture_copy(),
      supplementary_data: { related_ids: { order_id: "ORDER-1" } },
    });
    get_order_mock.mockResolvedValue({
      id: "ORDER-1",
      payment_source: {
        paypal: {
          email_address: "payer@paypal.example",
          name: { given_name: "Ada", surname: "Lovelace" },
          address: paypal_addr,
        },
      },
    });

    const approved = await deliver({
      event_type: "CHECKOUT.ORDER.APPROVED",
      resource: {
        id: "ORDER-1",
        payment_source: {
          paypal: {
            email_address: "payer@paypal.example",
            name: { given_name: "Ada", surname: "Lovelace" },
            address: paypal_addr,
          },
        },
        purchase_units: [{ custom_id: ORDER_ID }],
      },
    });
    expect(approved.status).toBe(200);
    expect(await donation_get(ORDER_ID)).toMatchObject({
      from_email: "payer@paypal.example",
      from_name: "Ada Lovelace",
      ...typed_addr,
    });

    const captured = await deliver(capture_ev());
    expect(captured.status).toBe(200);
    expect(await donation_get(ORDER_ID)).toMatchObject({
      status: "settled",
      ...typed_addr,
    });
  });

  it("keeps a donor-typed address on subscription activation and carries it onto a renewal sale", async () => {
    await seed_donation({
      frequency: "monthly",
      from_email: "donor@example.org",
      ...typed_addr,
    });
    get_plan_mock.mockResolvedValue({
      id: "P-1",
      name: "Monthly",
      product_id: "PROD-1",
      billing_cycles: [
        {
          tenure_type: "REGULAR",
          frequency: { interval_unit: "MONTH", interval_count: 1 },
        },
      ],
    });
    get_subscription_mock.mockResolvedValue({
      id: SUBS_ID,
      plan_id: "P-1",
      custom_id: ORDER_ID,
      status: "ACTIVE",
      subscriber: {
        email_address: "payer@paypal.example",
        name: { given_name: "Ada", surname: "Lovelace" },
        shipping_address: { address: paypal_addr },
      },
      billing_info: { next_billing_time: "2026-03-01T00:00:00.000Z" },
    });

    const activated = await deliver({
      id: "WH-ACT-ADDR",
      event_type: "BILLING.SUBSCRIPTION.ACTIVATED",
      resource: {
        id: SUBS_ID,
        plan_id: "P-1",
        custom_id: ORDER_ID,
        status: "ACTIVE",
        create_time: "2026-01-01T00:00:00.000Z",
        update_time: "2026-01-01T00:00:00.000Z",
        subscriber: {
          email_address: "payer@paypal.example",
          name: { given_name: "Ada", surname: "Lovelace" },
          shipping_address: { address: paypal_addr },
        },
        billing_info: { next_billing_time: "2026-02-01T00:00:00.000Z" },
      },
    });
    expect(activated.status).toBe(200);
    expect(await donation_get(ORDER_ID)).toMatchObject({
      from_email: "payer@paypal.example",
      from_name: "Ada Lovelace",
      ...typed_addr,
    });

    const first_sale = await deliver(sale_ev());
    expect(first_sale.status).toBe(200);
    expect(await donation_get(ORDER_ID)).toMatchObject({
      status: "settled",
      ...typed_addr,
    });

    const rebill_sale = await deliver({
      ...sale_ev(),
      id: "WH-SALE-2",
      resource: {
        ...sale_ev().resource,
        id: "SALE-2",
        create_time: "2026-02-02T00:00:00.000Z",
      },
    });
    expect(rebill_sale.status).toBe(200);
    const all_dons = await db().select().from(donations);
    const renewal = all_dons.find((d) => d.id !== ORDER_ID);
    expect(renewal).toBeDefined();
    expect(await donation_get(renewal!.id)).toMatchObject({
      status: "settled",
      ...typed_addr,
    });
  });

  it("fills in paypal's address on order approval when none was stored, and preserves a street-only address on an address-only capture order", async () => {
    await seed_donation({ from_email: "donor@example.org" });
    const approved = await deliver({
      event_type: "CHECKOUT.ORDER.APPROVED",
      resource: {
        id: "ORDER-1",
        payment_source: {
          paypal: {
            email_address: "payer@paypal.example",
            address: paypal_addr,
          },
        },
        purchase_units: [{ custom_id: ORDER_ID }],
      },
    });
    expect(approved.status).toBe(200);
    expect(await donation_get(ORDER_ID)).toMatchObject({
      from_addr_street: "99 Old Rd",
      from_addr_city: "Boston",
      from_addr_state: "MA",
      from_addr_zip_code: "02101",
      from_addr_country: "US",
    });

    await db().delete(donations);
    await seed_donation({
      from_email: "donor@example.org",
      from_addr_street: "123 Main St",
    });
    get_capture_mock.mockResolvedValue({
      ...capture_copy(),
      supplementary_data: { related_ids: { order_id: "ORDER-2" } },
    });
    get_order_mock.mockResolvedValue({
      id: "ORDER-2",
      payment_source: {
        paypal: { address: paypal_addr },
      },
    });

    const captured = await deliver(capture_ev());
    expect(captured.status).toBe(200);
    const don = await donation_get(ORDER_ID);
    expect(don).toMatchObject({
      status: "settled",
      from_addr_street: "123 Main St",
    });
    expect(don?.from_addr_city).toBeUndefined();
  });

  it("fills in paypal's shipping address on subscription activation and sale when none was stored", async () => {
    await seed_donation({
      frequency: "monthly",
      from_email: "donor@example.org",
    });
    get_plan_mock.mockResolvedValue({
      id: "P-1",
      name: "Monthly",
      product_id: "PROD-1",
      billing_cycles: [
        {
          tenure_type: "REGULAR",
          frequency: { interval_unit: "MONTH", interval_count: 1 },
        },
      ],
    });
    get_subscription_mock.mockResolvedValue({
      id: SUBS_ID,
      plan_id: "P-1",
      custom_id: ORDER_ID,
      status: "ACTIVE",
      subscriber: {
        email_address: "payer@paypal.example",
        name: { given_name: "Ada", surname: "Lovelace" },
        shipping_address: { address: paypal_addr },
      },
      billing_info: { next_billing_time: "2026-03-01T00:00:00.000Z" },
    });

    const activated = await deliver({
      id: "WH-ACT-FILL",
      event_type: "BILLING.SUBSCRIPTION.ACTIVATED",
      resource: {
        id: SUBS_ID,
        plan_id: "P-1",
        custom_id: ORDER_ID,
        status: "ACTIVE",
        create_time: "2026-01-01T00:00:00.000Z",
        update_time: "2026-01-01T00:00:00.000Z",
        subscriber: {
          email_address: "payer@paypal.example",
          name: { given_name: "Ada", surname: "Lovelace" },
          shipping_address: { address: paypal_addr },
        },
        billing_info: { next_billing_time: "2026-02-01T00:00:00.000Z" },
      },
    });
    expect(activated.status).toBe(200);
    expect(await donation_get(ORDER_ID)).toMatchObject({
      from_addr_street: "99 Old Rd",
      from_addr_city: "Boston",
      from_addr_state: "MA",
      from_addr_zip_code: "02101",
      from_addr_country: "US",
    });

    const sale = await deliver(sale_ev());
    expect(sale.status).toBe(200);
    expect(await donation_get(ORDER_ID)).toMatchObject({
      status: "settled",
      from_addr_street: "99 Old Rd",
      from_addr_city: "Boston",
    });
  });
});
