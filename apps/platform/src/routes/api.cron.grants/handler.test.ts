import { eq } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const wise_pay_mock = vi.hoisted(() => vi.fn());
const report_error_mock = vi.hoisted(() => vi.fn());
const send_alert = vi.hoisted(() => vi.fn());
const settle_spy = vi.hoisted(() => vi.fn());
const deductions = vi.hoisted(() => ({ on: false }));
/** runs right after the cron's pending snapshot — a write that commits
 * between the snapshot and the settle */
const after_snapshot = vi.hoisted(() => ({
  current: null as null | (() => Promise<void>),
}));

vi.mock("@/errors/report", () => ({ report_error: report_error_mock }));
vi.mock("$/env", () => ({
  stage: "test",
  wise: { profile_id: "1" },
  get owed_deductions() {
    return deductions.on;
  },
}));
// before every gift here, so a row a run may net once its notice is sent
const terms = vi.hoisted(() => ({ effective: "2026-01-01" }));
vi.mock("@/terms", async (io) => ({
  ...(await io<typeof import("@/terms")>()),
  get TERMS_RECOVERY_FROM() {
    return terms.effective;
  },
  TERMS_POSTED: "",
}));
vi.mock("$/kit/slack", () => ({ aws_monitor: { send_alert } }));
vi.mock("#/routes/api.q-handler.$event/handlers", () => ({
  run_handler: vi.fn(),
  recover_npo: vi.fn(),
}));
vi.mock("$/kit/queue-cf", async (orig) => ({
  ...(await orig<typeof import("$/kit/queue-cf")>()),
  queue_binding: () => ({ send: vi.fn() }),
}));
// wise at its http boundary; `wise_pay` runs for real over it unless a test
// replaces `wise_pay_mock`'s implementation
const wise = vi.hoisted(() => ({
  v2_account: vi.fn(async () => ({ currency: "USD" })),
  quote: vi.fn(async (_: string, q: { sourceAmount: number }) => ({
    id: `q-${q.sourceAmount}`,
    sourceAmount: q.sourceAmount,
    sourceCurrency: "USD",
    payOut: "BANK_TRANSFER",
  })),
  // none of ours: no recipient here is one of our own balances
  transfer: vi.fn(
    async (_: { customerTransactionId: string; quoteUuid: string }) => ({
      id: 9001,
      status: "incoming_payment_waiting",
    })
  ),
  fund_transfer: vi.fn(async () => ({ status: "COMPLETED" })),
}));
vi.mock("$/kit/wise", () => ({ wise }));
vi.mock("$/payouts/wise-pay", () => ({ wise_pay: wise_pay_mock }));
vi.mock("$/payouts/settle", async (io) => {
  const actual = await io<typeof import("$/payouts/settle")>();
  settle_spy.mockImplementation(actual.settle_npo_payouts);
  return { ...actual, settle_npo_payouts: settle_spy };
});
vi.mock("$/pg/queries/payout", async (io) => {
  const actual = await io<typeof import("$/pg/queries/payout")>();
  return {
    ...actual,
    pending_payouts: async () => {
      const snapshot = await actual.pending_payouts();
      await after_snapshot.current?.();
      return snapshot;
    },
  };
});
vi.mock("$/pg/db", () => ({
  with_db_scope: async (_ctx: unknown, callback: () => Promise<void>) =>
    callback(),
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

const { index } = await import("./handler");
const { Slack } = await import("@/slack");
const { NotFundedError } = await import("$/payouts/transfer");
const { resend_returned } = await import("$/payouts/resend-returned");
const { create_test_db } = await import("$/pg/test-utils/pglite");
const { banking_apps } = await import("$/pg/schema/banking");
const { donations } = await import("$/pg/schema/donation");
const { owed_amounts, owed_notices } = await import("$/pg/schema/owed");
const { owed_for_donation } = await import("$/pg/queries/owed");
const { npos } = await import("$/pg/schema/npo");
const { payouts, settlements } = await import("$/pg/schema/payout");

const db = () => test_db.current!.db;

const WISE_RECIPIENT = 777;
const TRANSFER_ID = 9001;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  after_snapshot.current = null;
  const { wise_pay } =
    await vi.importActual<typeof import("$/payouts/wise-pay")>(
      "$/payouts/wise-pay"
    );
  wise_pay_mock.mockReset().mockImplementation(wise_pay);
  wise.quote.mockClear();
  wise.transfer.mockClear();
  report_error_mock.mockReset();
  send_alert.mockReset();
  settle_spy.mockClear();
  deductions.on = false;
  terms.effective = "2026-01-01";
  await db().delete(owed_amounts);
  await db().delete(donations);
  await db().delete(payouts);
  await db().delete(settlements);
  await db().delete(banking_apps);
  await db().delete(npos);
});

async function seed_npo(o: {
  cash: number;
  payout_minimum?: number;
  recipient?: boolean;
  /** the bank's status; an old approval left it "approved", no default flag */
  bank_status?: "default" | "approved";
  /** a second npo in one test needs its own */
  ein?: string;
  recipient_id?: number;
  payout_method?: "wise" | "manual_wire";
}) {
  const [npo] = await db()
    .insert(npos)
    .values({
      registration_number: o.ein ?? "EIN-GRANTS",
      payout_method: o.payout_method,
      name: "Grants Test NPO",
      endow_designation: "Charity",
      overview_pt: "[]",
      hq_country: "United States",
      cash: o.cash,
      payout_minimum: o.payout_minimum,
    })
    .returning();
  if (o.recipient !== false) {
    await db()
      .insert(banking_apps)
      .values({
        id: String(o.recipient_id ?? WISE_RECIPIENT),
        npo_id: npo!.id,
        status: o.bank_status ?? "default",
      });
  }
  return npo!.id;
}

async function seed_payout(npo_id: number, id: string, amount: number) {
  await db()
    .insert(payouts)
    .values({
      id,
      source_id: `dist-${id}`,
      npo_id,
      source: "donation",
      date: "2026-09-01T00:00:00.000Z",
      amount,
      type: "pending",
    });
}

/** left `processing` by a run that died; no `ref` is a claim from before refs were stored */
async function seed_claimed(
  npo_id: number,
  id: string,
  amount: number,
  ref?: string
) {
  await seed_payout(npo_id, id, amount);
  await db()
    .update(payouts)
    .set({ type: "processing", message: ref ?? null })
    .where(eq(payouts.id, id));
}

/** a gift refunded after its grant went out, the npo owing `usd` on it */
async function seed_owed(npo_id: number, donation_id: string, usd: number) {
  await db().insert(donations).values({
    id: donation_id,
    upusd: 1,
    status: "refunded_loss",
    amount_base: usd,
    amount_tip: 0,
    amount_fee_allowance: 0,
    currency: "USD",
    frequency: "one-time",
    source: "bg-marketplace",
    via: "stripe:card",
  });
  const [owed] = await db()
    .insert(owed_amounts)
    .values({
      donation_id,
      npo_id,
      source: "refund",
      source_ref: `re_${donation_id}`,
      recorded_at: "2026-09-15T00:00:00.000Z",
      received_usd: usd,
    })
    .returning({ id: owed_amounts.id });
  // the party was told of it, so a run may net it
  await db().insert(owed_notices).values({
    owed_id: owed!.id,
    kind: "recorded",
    created_at: "2026-09-15T00:00:00.000Z",
    sent_at: "2026-09-15T00:00:00.000Z",
  });
}

const outstanding = async () =>
  (await owed_for_donation("don-owed")).map((o) => o.outstanding_usd);

async function mark_refunded(id: string) {
  await db()
    .update(payouts)
    .set({ type: "refunded" })
    .where(eq(payouts.id, id));
}

const payout_types = async () =>
  Object.fromEntries(
    (
      await db().select({ id: payouts.id, type: payouts.type }).from(payouts)
    ).map((r) => [r.id, r.type])
  );

const npo_cash = async (id: number) =>
  (await db().select({ cash: npos.cash }).from(npos).where(eq(npos.id, id)))[0]
    ?.cash;

describe("grants cron execute", () => {
  test("two overlapping Cloudflare grant ticks make one transfer", async () => {
    const { run_queue } = await import("../../../workers/queue");
    const ack_a = vi.fn();
    const retry_a = vi.fn();
    const ack_b = vi.fn();
    const retry_b = vi.fn();
    const npo_id = await seed_npo({ cash: 500 });
    await seed_payout(npo_id, "overlap", 100);
    function barrier() {
      let resolve!: () => void;
      const promise = new Promise<void>((ready) => {
        resolve = ready;
      });
      return { promise, resolve };
    }
    const first_snapshot = barrier();
    const both_snapshots = barrier();
    let snapshot_count = 0;
    after_snapshot.current = async () => {
      snapshot_count += 1;
      if (snapshot_count === 1) first_snapshot.resolve();
      if (snapshot_count === 2) both_snapshots.resolve();
      await both_snapshots.promise;
    };

    const deliver = (
      id: string,
      at: number,
      ack: () => void,
      retry: (options?: { delaySeconds?: number }) => void
    ) =>
      run_queue(
        {
          queue: "synthetic",
          messages: [
            {
              id,
              body: {
                kind: "cron-tick",
                payload: { job: "grants-execute", at },
              },
              attempts: 1,
              ack,
              retry,
            },
          ],
        },
        { waitUntil: vi.fn(), passThroughOnException: vi.fn() }
      );

    const first = deliver("test-grant-1", Date.UTC(2025, 0, 1), ack_a, retry_a);
    await Promise.race([
      first_snapshot.promise,
      first.then(() => {
        throw new Error("The first delivery returned before reading payouts");
      }),
    ]);
    await Promise.all([
      first,
      deliver("test-grant-2", Date.UTC(2025, 0, 4), ack_b, retry_b),
    ]);

    expect(ack_a).toHaveBeenCalledOnce();
    expect(retry_a).not.toHaveBeenCalled();
    expect(ack_b).toHaveBeenCalledOnce();
    expect(retry_b).not.toHaveBeenCalled();
    expect(snapshot_count).toBe(2);
    expect(wise_pay_mock).toHaveBeenCalledTimes(1);
    expect(wise.transfer).toHaveBeenCalledTimes(1);
    expect(await db().select().from(settlements)).toHaveLength(1);
    expect(report_error_mock).not.toHaveBeenCalled();
    expect(await npo_cash(npo_id)).toBe(400);
  });

  test("pays the npo its full pending total and settles every payout", async () => {
    const npo_id = await seed_npo({ cash: 500 });
    await seed_payout(npo_id, "p-1", 60);
    await seed_payout(npo_id, "p-2", 40);

    await index();

    expect(report_error_mock).not.toHaveBeenCalled();
    expect(settle_spy).toHaveBeenCalledOnce();
    expect(settle_spy.mock.calls[0]![0]).toMatchObject({ id: npo_id });
    expect([...settle_spy.mock.calls[0]![1]].sort()).toEqual(["p-1", "p-2"]);
    expect(wise_pay_mock).toHaveBeenCalledOnce();
    expect(wise_pay_mock).toHaveBeenCalledWith(
      WISE_RECIPIENT,
      100,
      expect.any(String)
    );
    const ref = wise_pay_mock.mock.calls[0]![2];
    expect(send_alert).toHaveBeenCalledOnce();
    expect(send_alert).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "NOTICE",
        title: expect.stringMatching(/^Grant paid for npo:/),
        fields: [
          { name: "amount", value: "100" },
          { name: "transfer_id", value: String(TRANSFER_ID) },
          { name: "ref_id", value: ref },
        ],
      })
    );
    expect(await payout_types()).toEqual({
      "p-1": "processing",
      "p-2": "processing",
    });
    const [stlmt] = await db().select().from(settlements);
    expect(stlmt).toMatchObject({ id: String(TRANSFER_ID), amount: 100 });
    expect([...(stlmt?.sources ?? [])].sort()).toEqual([
      "dist-p-1",
      "dist-p-2",
    ]);
    expect(await npo_cash(npo_id)).toBe(400);
  });

  test("a payout refunded after the snapshot is left out of the transfer and the settlement", async () => {
    const npo_id = await seed_npo({ cash: 500 });
    await seed_payout(npo_id, "p-1", 60);
    await seed_payout(npo_id, "p-2", 40);
    after_snapshot.current = () => mark_refunded("p-2");

    await index();

    expect(report_error_mock).not.toHaveBeenCalled();
    expect(wise_pay_mock).toHaveBeenCalledWith(
      WISE_RECIPIENT,
      60,
      expect.any(String)
    );
    expect(await payout_types()).toEqual({
      "p-1": "processing",
      "p-2": "refunded",
    });
    const [stlmt] = await db().select().from(settlements);
    expect(stlmt).toMatchObject({ amount: 60, sources: ["dist-p-1"] });
    expect(await npo_cash(npo_id)).toBe(440);
  });

  test("no transfer when every snapshot payout was refunded meanwhile", async () => {
    // the column has no db check, so a zero minimum is storable and only the
    // nothing-pending guard stops a zero wise transfer
    const npo_id = await seed_npo({ cash: 500, payout_minimum: 0 });
    await seed_payout(npo_id, "p-1", 60);
    await seed_payout(npo_id, "p-2", 40);
    after_snapshot.current = async () => {
      await mark_refunded("p-1");
      await mark_refunded("p-2");
    };

    await index();

    expect(report_error_mock).not.toHaveBeenCalled();
    expect(wise_pay_mock).not.toHaveBeenCalled();
    expect(await payout_types()).toEqual({
      "p-1": "refunded",
      "p-2": "refunded",
    });
    expect(await db().select().from(settlements)).toEqual([]);
    expect(await npo_cash(npo_id)).toBe(500);
  });

  test("payouts a past run claimed and never settled raise one alert naming each claim's wise ref, and the run still pays", async () => {
    const npo_id = await seed_npo({ cash: 500 });
    await seed_claimed(npo_id, "stuck-1", 70, "ref-a");
    await seed_claimed(npo_id, "stuck-2", 30, "ref-a");
    await seed_claimed(npo_id, "stuck-3", 20);
    await seed_payout(npo_id, "p-1", 60);

    await index();

    const errors = send_alert.mock.calls
      .map(([a]) => a)
      .filter((a) => a.type === "ERROR");
    expect(errors).toHaveLength(1);
    expect(errors[0].title).toMatch(/claimed but not settled/);
    expect(errors[0].body).toContain(
      `npo:${npo_id} ref ref-a: stuck-1, stuck-2`
    );
    expect(errors[0].body).toContain(`npo:${npo_id} ref unknown: stuck-3`);
    // a claim that netted has its deductions booked under its ref
    expect(errors[0].body).toContain(
      `unrecover_owed({ npo_id: ${npo_id}, ref: "ref-a" })`
    );
    expect(wise_pay_mock).toHaveBeenCalledWith(
      WISE_RECIPIENT,
      60,
      expect.any(String)
    );
    expect(await payout_types()).toEqual({
      "stuck-1": "processing",
      "stuck-2": "processing",
      "stuck-3": "processing",
      "p-1": "processing",
    });
  });

  test("an unsettled-claims alert that fails to send is reported and the run still pays", async () => {
    const npo_id = await seed_npo({ cash: 500 });
    await seed_claimed(npo_id, "stuck-1", 70, "ref-a");
    await seed_payout(npo_id, "p-1", 60);
    const slack_down = new Error("slack 502");
    send_alert.mockImplementation(async (a) => {
      if (a.type === "ERROR") throw slack_down;
    });

    const res = await index();

    expect(res.statusCode).toBe(200);
    expect(report_error_mock).toHaveBeenCalledWith(slack_down);
    expect(await payout_types()).toMatchObject({ "p-1": "processing" });
  });

  test("a snapshot under the npo's minimum claims nothing", async () => {
    const npo_id = await seed_npo({ cash: 500, payout_minimum: 80 });
    await seed_payout(npo_id, "p-1", 30);
    await seed_payout(npo_id, "p-2", 40);

    await index();

    expect(report_error_mock).not.toHaveBeenCalled();
    expect(settle_spy).not.toHaveBeenCalled();
    expect(wise_pay_mock).not.toHaveBeenCalled();
    expect(await payout_types()).toEqual({
      "p-1": "pending",
      "p-2": "pending",
    });
  });

  test("an npo paid by manual wire is never sent through wise: its payouts stay pending while a wise npo in the same run is paid", async () => {
    const wired = await seed_npo({
      cash: 5000,
      ein: "EIN-WIRED",
      recipient_id: 888,
      payout_method: "manual_wire",
    });
    await seed_payout(wired, "w-1", 3000);
    const paid = await seed_npo({ cash: 500 });
    await seed_payout(paid, "p-1", 100);
    const info = vi.spyOn(console, "info").mockImplementation(() => {});

    await index();

    expect(report_error_mock).not.toHaveBeenCalled();
    expect(settle_spy).toHaveBeenCalledOnce();
    expect(settle_spy.mock.calls[0]![0]).toMatchObject({ id: paid });
    expect(wise_pay_mock).toHaveBeenCalledOnce();
    expect(wise_pay_mock).toHaveBeenCalledWith(
      WISE_RECIPIENT,
      100,
      expect.any(String)
    );
    expect(await payout_types()).toEqual({
      "w-1": "pending",
      "p-1": "processing",
    });
    expect(await npo_cash(wired)).toBe(5000);
    expect(info).toHaveBeenCalledWith(`npo:${wired} not paid: manual wire`);
    info.mockRestore();
  });

  test("a pending total of 49.996 meets a 50 minimum and is paid as 50", async () => {
    const npo_id = await seed_npo({ cash: 500, payout_minimum: 50 });
    await seed_payout(npo_id, "p-1", 24.998);
    await seed_payout(npo_id, "p-2", 24.998);

    await index();

    expect(wise_pay_mock).toHaveBeenCalledWith(
      WISE_RECIPIENT,
      50,
      expect.any(String)
    );
    expect(await payout_types()).toEqual({
      "p-1": "processing",
      "p-2": "processing",
    });
  });

  test("a transfer that fails before funding alerts ops with the refusal reason, sends no paid notice, and leaves payouts pending", async () => {
    const npo_id = await seed_npo({ cash: 500 });
    await seed_payout(npo_id, "p-1", 60);
    await seed_payout(npo_id, "p-2", 40);
    wise_pay_mock.mockRejectedValue(
      new NotFundedError(
        JSON.stringify({
          errors: [
            {
              code: "error.route.not.supported",
              message:
                "Sorry, you can't send between these currencies right now.",
            },
          ],
        }),
        "quote"
      )
    );

    await index();

    expect(wise_pay_mock).toHaveBeenCalledOnce();
    const [, , ref] = wise_pay_mock.mock.calls[0]!;
    expect(send_alert).toHaveBeenCalledOnce();
    expect(send_alert).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "ERROR",
        title: `Grant not paid for npo:${npo_id}: Grants Test NPO`,
        body: [
          "Payouts were released back to pending after a pre-funding refusal and will retry on the next run: quote: error.route.not.supported: Sorry, you can't send between these currencies right now.",
          "Payout IDs (2): p-1, p-2",
        ].join("\n"),
        fields: [
          { name: "amount", value: "100" },
          { name: "recipient", value: String(WISE_RECIPIENT) },
          { name: "ref_id", value: ref },
        ],
      })
    );
    expect(await payout_types()).toEqual({
      "p-1": "pending",
      "p-2": "pending",
    });
    expect(await npo_cash(npo_id)).toBe(500);
  });

  test("a refusal alert with many UUID payouts keeps every payout ID intact in the rendered Slack payload", async () => {
    const npo_id = await seed_npo({ cash: 1000 });
    const ids = Array.from(
      { length: 10 },
      (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`
    );
    for (const id of ids) {
      await seed_payout(npo_id, id, 100);
    }
    wise_pay_mock.mockRejectedValue(
      new NotFundedError(new Error("route paused"), "quote")
    );

    await index();

    expect(send_alert).toHaveBeenCalledOnce();
    const alert = send_alert.mock.calls[0]![0];
    const fetch_spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(Response.json({ ok: true }));
    try {
      await new Slack("C-TEST", "xoxb-test").send_alert(alert);
      const [, init] = fetch_spy.mock.calls[0]!;
      const payload = JSON.parse(String(init?.body)) as {
        attachments: {
          blocks: {
            type: string;
            text?: { text: string };
            fields?: { text: string }[];
          }[];
        }[];
      };
      const blocks = payload.attachments[0]!.blocks;
      const body_text = blocks
        .flatMap((b) => (b.type === "section" && b.text ? [b.text.text] : []))
        .slice(1)
        .join("");
      for (const id of ids) {
        expect(body_text).toContain(id);
      }
      expect(body_text).not.toContain("…");
      const field_texts = blocks.flatMap((b) =>
        b.type === "section" && b.fields ? b.fields.map((f) => f.text) : []
      );
      expect(field_texts).toEqual(
        expect.arrayContaining([
          "*amount*\n1000",
          `*recipient*\n${WISE_RECIPIENT}`,
        ])
      );
      expect(field_texts.every((t) => !t.includes("…"))).toBe(true);
    } finally {
      fetch_spy.mockRestore();
    }
  });

  test("switched on, a pre-funding refusal reports the net amount, restores owed, and leaves payouts pending", async () => {
    deductions.on = true;
    const npo_id = await seed_npo({ cash: 500 });
    await seed_payout(npo_id, "p-1", 500);
    await seed_owed(npo_id, "don-owed", 93.2);
    wise_pay_mock.mockRejectedValue(
      new NotFundedError(new Error("insufficient balance"), "fund")
    );

    await index();

    const [, , ref] = wise_pay_mock.mock.calls[0]!;
    expect(send_alert).toHaveBeenCalledOnce();
    expect(send_alert).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "ERROR",
        title: `Grant not paid for npo:${npo_id}: Grants Test NPO`,
        body: [
          "Payouts were released back to pending after a pre-funding refusal and will retry on the next run: fund: insufficient balance",
          "Payout IDs (1): p-1",
        ].join("\n"),
        fields: [
          { name: "amount", value: "406.8" },
          { name: "recipient", value: String(WISE_RECIPIENT) },
          { name: "ref_id", value: ref },
        ],
      })
    );
    expect(await payout_types()).toEqual({ "p-1": "pending" });
    const [o] = await db().select().from(owed_amounts);
    expect(o!.outstanding_usd).toBe(93.2);
  });

  test("a slack failure on a pre-funding refusal alert does not stop later nonprofits from being paid", async () => {
    const blocked = await seed_npo({ cash: 500 });
    const paid = await seed_npo({
      cash: 500,
      ein: "EIN-GRANTS-2",
      recipient_id: WISE_RECIPIENT + 1,
    });
    await seed_payout(blocked, "p-blocked", 60);
    await seed_payout(paid, "p-paid", 80);

    wise_pay_mock
      .mockRejectedValueOnce(
        new NotFundedError(new Error("quote 503"), "quote")
      )
      .mockResolvedValueOnce(9002);
    send_alert.mockRejectedValueOnce(new Error("slack down"));

    await index();

    expect(await payout_types()).toEqual({
      "p-blocked": "pending",
      "p-paid": "processing",
    });
    expect(await npo_cash(paid)).toBe(420);
    expect(send_alert).toHaveBeenCalledTimes(2);
    expect(send_alert).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: "NOTICE",
        title: `Grant paid for npo:${paid}: Grants Test NPO`,
      })
    );
    expect(report_error_mock).toHaveBeenCalledWith(
      expect.objectContaining({ message: "slack down" }),
      { npo_id: blocked }
    );
  });

  test("no transfer when the still-pending total falls under the payout minimum", async () => {
    const npo_id = await seed_npo({ cash: 500, payout_minimum: 50 });
    await seed_payout(npo_id, "p-1", 30);
    await seed_payout(npo_id, "p-2", 40);
    after_snapshot.current = () => mark_refunded("p-2");

    await index();

    expect(report_error_mock).not.toHaveBeenCalled();
    expect(wise_pay_mock).not.toHaveBeenCalled();
    expect(await payout_types()).toEqual({
      "p-1": "pending",
      "p-2": "refunded",
    });
    expect(await db().select().from(settlements)).toEqual([]);
    expect(await npo_cash(npo_id)).toBe(500);
  });

  test("switched on, pays the npo its pending total less what it owes", async () => {
    deductions.on = true;
    const npo_id = await seed_npo({ cash: 500 });
    await seed_payout(npo_id, "p-1", 500);
    await seed_owed(npo_id, "don-owed", 93.2);

    await index();

    expect(wise.quote.mock.calls.map(([, q]) => q.sourceAmount)).toEqual([
      406.8,
    ]);
    expect(wise.transfer).toHaveBeenCalledWith(
      expect.objectContaining({ targetAccount: String(WISE_RECIPIENT) })
    );
    expect(await outstanding()).toEqual([0]);
  });

  test("switched on, an npo under its minimum that owes at least its pending total is settled with no transfer, and ops told", async () => {
    deductions.on = true;
    const npo_id = await seed_npo({ cash: 80, payout_minimum: 100 });
    await seed_payout(npo_id, "p-1", 80);
    await seed_owed(npo_id, "don-owed", 93.2);

    await index();

    expect(report_error_mock).not.toHaveBeenCalled();
    expect(wise_pay_mock).not.toHaveBeenCalled();
    expect(await payout_types()).toEqual({ "p-1": "settled" });
    expect(await outstanding()).toEqual([13.2]);
    const [stlmt] = await db().select().from(settlements);
    expect(send_alert).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "NOTICE",
        title: expect.stringMatching(/^Grant recovered as owed for npo:/),
        fields: [
          { name: "amount", value: "80" },
          { name: "ref_id", value: stlmt!.id },
        ],
      })
    );
  });

  test("switched on, an npo with no wise recipient that owes at least its pending total is settled with no transfer", async () => {
    deductions.on = true;
    const npo_id = await seed_npo({ cash: 80, recipient: false });
    await seed_payout(npo_id, "p-1", 80);
    await seed_owed(npo_id, "don-owed", 93.2);

    await index();

    expect(report_error_mock).not.toHaveBeenCalled();
    expect(await payout_types()).toEqual({ "p-1": "settled" });
  });

  test.each([
    ["more than", 93.2],
    ["exactly", 80],
  ])(
    "switched on, an npo paid by manual wire that owes %s its pending total is settled as recovered, its cash debited by the gross, nothing sent",
    async (_, owes) => {
      deductions.on = true;
      const npo_id = await seed_npo({
        cash: 500,
        payout_method: "manual_wire",
      });
      await seed_payout(npo_id, "p-1", 80);
      await seed_owed(npo_id, "don-owed", owes);

      await index();

      expect(report_error_mock).not.toHaveBeenCalled();
      expect(wise_pay_mock).not.toHaveBeenCalled();
      expect(settle_spy.mock.calls[0]![0]).toMatchObject({
        id: npo_id,
        payout_method: "manual_wire",
      });
      expect(settle_spy.mock.calls[0]![2]).toBeNull();
      expect(await payout_types()).toEqual({ "p-1": "settled" });
      expect(await npo_cash(npo_id)).toBe(420);
      expect(send_alert).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "NOTICE",
          title: expect.stringMatching(/^Grant recovered as owed for npo:/),
        })
      );
    }
  );

  test("switched on, an npo paid by manual wire whose net is payable stays pending", async () => {
    deductions.on = true;
    const npo_id = await seed_npo({ cash: 500, payout_method: "manual_wire" });
    await seed_payout(npo_id, "p-1", 300);
    await seed_owed(npo_id, "don-owed", 93.2);

    await index();

    expect(report_error_mock).not.toHaveBeenCalled();
    expect(wise_pay_mock).not.toHaveBeenCalled();
    expect(await payout_types()).toEqual({ "p-1": "pending" });
    expect(await npo_cash(npo_id)).toBe(500);
    expect(await db().select().from(settlements)).toEqual([]);
  });

  test("switched on with no terms effective date, a snapshot under the minimum claims nothing, as if switched off", async () => {
    deductions.on = true;
    terms.effective = "soon";
    send_alert.mockResolvedValue(undefined);
    const npo_id = await seed_npo({ cash: 500, payout_minimum: 80 });
    await seed_payout(npo_id, "p-1", 30);
    await seed_owed(npo_id, "don-owed", 50);

    await index();

    expect(report_error_mock).not.toHaveBeenCalled();
    expect(await payout_types()).toEqual({ "p-1": "pending" });
    expect(await outstanding()).toEqual([50]);
  });

  test("switched on, an npo with no wise recipient owed a transfer is left pending", async () => {
    deductions.on = true;
    const npo_id = await seed_npo({ cash: 500, recipient: false });
    await seed_payout(npo_id, "p-1", 500);
    await seed_owed(npo_id, "don-owed", 93.2);

    await index();

    expect(report_error_mock).not.toHaveBeenCalled();
    expect(wise_pay_mock).not.toHaveBeenCalled();
    expect(await payout_types()).toEqual({ "p-1": "pending" });
    expect(await outstanding()).toEqual([93.2]);
  });

  test.each([
    ["off", false],
    ["on", true],
  ])(
    "switched %s, an npo with no bank is held until it adds one, then the next run pays what was held",
    async (_, on) => {
      deductions.on = on;
      const npo_id = await seed_npo({ cash: 100, recipient: false });
      await seed_payout(npo_id, "p-1", 60);
      await seed_payout(npo_id, "p-2", 40);

      await index();

      expect(report_error_mock).not.toHaveBeenCalled();
      expect(wise.transfer).not.toHaveBeenCalled();
      expect(await payout_types()).toEqual({
        "p-1": "pending",
        "p-2": "pending",
      });
      expect(await npo_cash(npo_id)).toBe(100);

      await db()
        .insert(banking_apps)
        .values({ id: String(WISE_RECIPIENT), npo_id, status: "default" });
      await index();

      expect(report_error_mock).not.toHaveBeenCalled();
      expect(wise_pay_mock).toHaveBeenCalledOnce();
      expect(wise_pay_mock).toHaveBeenCalledWith(
        WISE_RECIPIENT,
        100,
        expect.any(String)
      );
      expect(await payout_types()).toEqual({
        "p-1": "processing",
        "p-2": "processing",
      });
      expect(await npo_cash(npo_id)).toBe(0);
    }
  );

  test("an approved bank with no default flag is still paid", async () => {
    const npo_id = await seed_npo({ cash: 100, bank_status: "approved" });
    await seed_payout(npo_id, "p-1", 100);

    await index();

    expect(report_error_mock).not.toHaveBeenCalled();
    expect(wise_pay_mock).toHaveBeenCalledOnce();
    expect(wise_pay_mock).toHaveBeenCalledWith(
      WISE_RECIPIENT,
      100,
      expect.any(String)
    );
    expect(await payout_types()).toEqual({ "p-1": "processing" });
  });

  test("two approved banks and no default: no bank is guessed, the payout stays pending", async () => {
    const npo_id = await seed_npo({ cash: 100, bank_status: "approved" });
    await seed_payout(npo_id, "p-1", 100);
    await db()
      .insert(banking_apps)
      .values({
        id: String(WISE_RECIPIENT - 1),
        npo_id,
        status: "approved",
        updated_at: "2030-01-01T00:00:00Z",
      });

    await index();

    expect(report_error_mock).not.toHaveBeenCalled();
    expect(wise_pay_mock).not.toHaveBeenCalled();
    expect(await payout_types()).toEqual({ "p-1": "pending" });
    expect(await npo_cash(npo_id)).toBe(100);
  });

  /** a run whose transfer came back: its payout `returned`, its settlement too */
  async function seed_returned(npo_id: number, id: string, amount: number) {
    await db()
      .insert(settlements)
      .values({
        id: `sttl-${id}`,
        other_id: `ref-${id}`,
        npo_id,
        date: "2026-09-02T00:00:00.000Z",
        amount,
        sources: [`dist-${id}`],
        status: "returned",
        // the account that bounced: the hold lifts only for a different one
        recipient_id: String(WISE_RECIPIENT),
      });
    await seed_payout(npo_id, id, amount);
    await db()
      .update(payouts)
      .set({
        type: "returned",
        settled_id: `sttl-${id}`,
        settled_date: "2026-09-02T00:00:00.000Z",
      })
      .where(eq(payouts.id, id));
  }

  const old_account = () =>
    db()
      .update(banking_apps)
      .set({ updated_at: "2026-06-01T00:00:00.000Z" })
      .where(eq(banking_apps.id, String(WISE_RECIPIENT)));

  test.each([false, true])(
    "an npo with a returned payout is sent nothing, and ops is told once (netting %s)",
    async (nets) => {
      deductions.on = nets;
      const npo_id = await seed_npo({ cash: 300 });
      await old_account();
      await seed_returned(npo_id, "p-back", 100);
      await seed_payout(npo_id, "p-new", 200);

      await index();
      await index();

      expect(wise_pay_mock).not.toHaveBeenCalled();
      expect(await payout_types()).toEqual({
        "p-back": "returned",
        "p-new": "pending",
      });
      expect(await npo_cash(npo_id)).toBe(300);
      const held = send_alert.mock.calls
        .map(([a]) => a)
        .filter((a) => a.title.startsWith("Grants held"));
      expect(held).toEqual([
        expect.objectContaining({
          type: "ERROR",
          title: `Grants held for npo:${npo_id}: Grants Test NPO`,
          fields: expect.arrayContaining([
            { name: "returned", value: "1 payout(s), 100" },
            { name: "pending", value: "200" },
          ]),
        }),
      ]);
      const [s] = await db().select().from(settlements);
      expect(s?.hold_alerted_at).not.toBeNull();
    }
  );

  test("an npo whose transfer is bounced is sent nothing, and ops is told it bounced", async () => {
    const npo_id = await seed_npo({ cash: 300 });
    await old_account();
    await seed_returned(npo_id, "p-back", 100);
    await db()
      .update(settlements)
      .set({ status: "bounced_back", date: new Date().toISOString() });
    await db()
      .update(payouts)
      .set({ type: "bounced", settled_date: null })
      .where(eq(payouts.id, "p-back"));
    await seed_payout(npo_id, "p-new", 200);
    // the account that bounced was approved before the transfer went out
    await db()
      .update(banking_apps)
      .set({ updated_at: "2026-06-01T00:00:00.000Z" })
      .where(eq(banking_apps.id, String(WISE_RECIPIENT)));

    await index();

    expect(wise_pay_mock).not.toHaveBeenCalled();
    expect(await payout_types()).toEqual({
      "p-back": "bounced",
      "p-new": "pending",
    });
    const held = send_alert.mock.calls
      .map(([a]) => a)
      .filter((a) => a.title.startsWith("Grants held"));
    expect(held).toEqual([
      expect.objectContaining({
        body: expect.stringContaining(
          "Wise may still deliver it late or refund it"
        ),
        fields: expect.arrayContaining([
          {
            name: "returned",
            value: "bounced: not credited unless Wise refunds it",
          },
        ]),
      }),
    ]);
  });

  test("an npo whose transfer was charged back is sent nothing, and ops is told to resolve it by hand", async () => {
    const npo_id = await seed_npo({ cash: 300 });
    await old_account();
    await seed_returned(npo_id, "p-back", 100);
    await db()
      .update(settlements)
      .set({ status: "charged_back", date: new Date().toISOString() });
    await db()
      .update(payouts)
      .set({ type: "bounced", settled_date: null })
      .where(eq(payouts.id, "p-back"));
    await seed_payout(npo_id, "p-new", 200);
    // the account that bounced was approved before the transfer went out
    await db()
      .update(banking_apps)
      .set({ updated_at: "2026-06-01T00:00:00.000Z" })
      .where(eq(banking_apps.id, String(WISE_RECIPIENT)));

    await index();

    expect(wise_pay_mock).not.toHaveBeenCalled();
    expect(await payout_types()).toEqual({
      "p-back": "bounced",
      "p-new": "pending",
    });
    const held = send_alert.mock.calls
      .map(([a]) => a)
      .filter((a) => a.title.startsWith("Grants held"));
    expect(held).toEqual([
      expect.objectContaining({
        body: expect.stringMatching(
          /resolve them with the steps in the alert titled Wise transfer charged_back.*never cancel the payouts/
        ),
        fields: expect.arrayContaining([
          {
            name: "returned",
            value: "charged back: not credited",
          },
        ]),
      }),
    ]);
  });

  test.each(["bounced", "refunded_loss"] as const)(
    "a charged-back run's %s payout is never re-sent, and nothing is paid to the old account, across runs and re-sends",
    async (type) => {
      const npo_id = await seed_npo({ cash: 300 });
      await old_account();
      await seed_returned(npo_id, "p-back", 100);
      await db()
        .update(settlements)
        .set({ status: "charged_back", date: new Date().toISOString() });
      await db().update(payouts).set({ type }).where(eq(payouts.id, "p-back"));
      await seed_payout(npo_id, "p-new", 200);

      await index();
      await index();
      const resent = await resend_returned(npo_id);

      expect(wise_pay_mock).not.toHaveBeenCalled();
      expect(resent).toMatchObject({ status: "held" });
      expect(await payout_types()).toEqual({
        "p-back": type,
        "p-new": "pending",
      });
      expect(await npo_cash(npo_id)).toBe(300);
    }
  );

  test("a hold alert that fails to send is tried again on the next run", async () => {
    const npo_id = await seed_npo({ cash: 300 });
    await old_account();
    await seed_returned(npo_id, "p-back", 100);
    await seed_payout(npo_id, "p-new", 200);
    send_alert.mockRejectedValueOnce(new Error("slack down"));

    await index();
    const [s] = await db().select().from(settlements);
    expect(s?.hold_alerted_at).toBeNull();
    await index();

    expect(
      send_alert.mock.calls.filter(([a]) => a.title.startsWith("Grants held"))
    ).toHaveLength(2);
  });

  test("an npo whose returned payouts were all refunded stays held: its account is still the one that bounced", async () => {
    const npo_id = await seed_npo({ cash: 200 });
    await old_account();
    await seed_returned(npo_id, "p-back", 100);
    await mark_refunded("p-back");
    await seed_payout(npo_id, "p-new", 200);

    await index();

    expect(wise_pay_mock).not.toHaveBeenCalled();
    expect(await payout_types()).toEqual({
      "p-back": "refunded",
      "p-new": "pending",
    });
    const held = send_alert.mock.calls
      .map(([a]) => a)
      .filter((a) => a.title.startsWith("Grants held"));
    expect(held).toEqual([
      expect.objectContaining({
        fields: expect.arrayContaining([
          { name: "returned", value: "none left" },
          { name: "pending", value: "200" },
        ]),
      }),
    ]);
  });

  test("an npo whose returned transfer awaits repair is held like a returned one, and ops is told once", async () => {
    const npo_id = await seed_npo({ cash: 300 });
    await old_account();
    await db()
      .insert(settlements)
      .values({
        id: "sttl-repair",
        other_id: "ref-repair",
        npo_id,
        date: "2026-09-02T00:00:00.000Z",
        amount: 100,
        sources: ["dist-p-loss"],
        status: "awaiting_repair",
        recipient_id: String(WISE_RECIPIENT),
      });
    await seed_payout(npo_id, "p-new", 200);

    await index();
    await index();

    expect(wise_pay_mock).not.toHaveBeenCalled();
    expect(await payout_types()).toEqual({ "p-new": "pending" });
    expect(await npo_cash(npo_id)).toBe(300);
    const held = send_alert.mock.calls
      .map(([a]) => a)
      .filter((a) => a.title.startsWith("Grants held"));
    expect(held).toEqual([
      expect.objectContaining({
        body: expect.stringContaining("which payouts it covered is unclear"),
        fields: expect.arrayContaining([
          { name: "returned", value: "awaiting repair: nothing credited yet" },
          { name: "pending", value: "200" },
        ]),
      }),
    ]);
  });

  test("a new account made default releases the hold: the next run pays the returned payouts with the new ones", async () => {
    const { bapp_set_default } = await import("$/pg/queries/banking");
    const { resend_returned } = await import("$/payouts/resend-returned");
    const npo_id = await seed_npo({ cash: 300 });
    await old_account();
    await seed_returned(npo_id, "p-back", 100);
    await seed_payout(npo_id, "p-new", 200);
    await index();
    expect(wise_pay_mock).not.toHaveBeenCalled();

    await db()
      .insert(banking_apps)
      .values({ id: "778", npo_id, status: "approved" });
    await bapp_set_default("778", npo_id);
    await resend_returned(npo_id);
    // the hold is under test, not the wise chain
    wise_pay_mock.mockResolvedValue(TRANSFER_ID);
    await index();

    expect(wise_pay_mock).toHaveBeenCalledOnce();
    expect(wise_pay_mock).toHaveBeenCalledWith(778, 300, expect.any(String));
    expect(await payout_types()).toEqual({
      "p-back": "processing",
      "p-new": "processing",
    });
    expect(await npo_cash(npo_id)).toBe(0);
  });
});
