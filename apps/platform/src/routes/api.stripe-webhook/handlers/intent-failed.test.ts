import { render } from "react-email";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  donation_donors,
  donation_recipients,
  donation_settlements,
  donations,
} from "$/pg/schema/donation";
import { npos } from "$/pg/schema/npo";
import { partner_events, partner_payments } from "$/pg/schema/partner";
import type { TestDb } from "$/pg/test-utils/pglite";

// --- mocks (hoisted) ---

// `fail_tx` stands in for a db hiccup on the transaction the partner write
// takes, which is where a non-partner gift must not be held up
const test_db = vi.hoisted(() => ({
  current: null as TestDb | null,
  fail_tx: false,
}));
vi.mock("$/pg/db", () => ({
  db: new Proxy(
    {},
    {
      get(_, prop) {
        const real = test_db.current?.db;
        if (!real) throw new Error("test_db not initialized");
        if (prop === "transaction" && test_db.fail_tx) {
          return () => Promise.reject(new Error("db hiccup"));
        }
        return (real as any)[prop];
      },
    }
  ),
}));

const send_email_mock = vi.hoisted(() => vi.fn());
const template_mock = vi.hoisted(() =>
  vi.fn((_d: any) => ({ node: null, subject: "donation failed" }))
);
const invoice_payments_list_mock = vi.hoisted(() => vi.fn());
// partner events are pushed through `schedule` once the write commits
const schedule = vi.hoisted(() => vi.fn(async (..._msgs: unknown[]) => {}));

vi.mock("emails", () => ({ donation_error: { template: template_mock } }));
vi.mock("$/email", () => ({ send_email: send_email_mock }));
vi.mock("$/kit/queue", () => ({ enqueue: vi.fn(), schedule }));
vi.mock("$/kit/stripe", () => ({
  stripe: { invoicePayments: { list: invoice_payments_list_mock } },
}));

// --- imports (after mocks) ---

import {
  events_of,
  seed_partner,
  with_events_broken,
} from "$/__tests__/fixtures/partner";
import { create_test_db } from "$/pg/test-utils/pglite";

const { handle_intent_failed } = await import("./intent-failed");
const { handle_setup_intent_failed } = await import("./setup-intent-failed");

const ORDER_ID = "0195c1f0-4c37-7c1a-b8f1-1f1f0a2f9d3e";

let npo_id: number;
const db = () => test_db.current!.db;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  vi.clearAllMocks();
  test_db.fail_tx = false;
  template_mock.mockReturnValue({ node: null, subject: "donation failed" });
  send_email_mock.mockResolvedValue(undefined);
  await db().delete(partner_events);
  await db().delete(partner_payments);
  await db().delete(donation_settlements);
  await db().delete(donation_donors);
  await db().delete(donation_recipients);
  await db().delete(donations);
  await db().delete(npos);

  const [npo] = await db()
    .insert(npos)
    .values({
      registration_number: "EIN-STRIPE-FAILED",
      name: "Freegan Food Foundation",
      endow_designation: "Charity",
      overview_pt: "[]",
      hq_country: "United States",
    })
    .returning();
  npo_id = npo!.id;
  await seed_order();
});

/** the donor identity lives on the order row, not on the intent */
async function seed_order() {
  await db().insert(donations).values({
    id: ORDER_ID,
    upusd: 1,
    status: "confirmed",
    amount_base: 100,
    amount_tip: 0,
    amount_fee_allowance: 0,
    currency: "USD",
    frequency: "one-time",
    source: "bg-marketplace",
    via: "stripe:card",
  });
  await db().insert(donation_recipients).values({
    donation_id: ORDER_ID,
    npo_id,
    name: "Freegan Food Foundation",
    type: "npo",
  });
  await db().insert(donation_donors).values({
    donation_id: ORDER_ID,
    email: "ada@example.org",
    name: "Ada Lovelace",
  });
}

const reseed_donor = async (from_name: string | null) => {
  await db().delete(donation_donors);
  await db()
    .insert(donation_donors)
    .values({
      donation_id: ORDER_ID,
      email: "ada@example.org",
      name: from_name as string,
    });
};

const seed_partner_gift = () =>
  seed_partner(db(), { npo_id, donation_id: ORDER_ID });

/**
 * a payment intent as the donation-intents route creates it: the only key in
 * `metadata` is `order_id` (see $/donation-intents/stripe/payment-intent.ts).
 * an automatic-payment-methods intent lists every method the Dashboard
 * enables, bank debit among them, whatever the donor paid with
 */
const failed = (
  metadata: Record<string, string>,
  err: Record<string, unknown> | null = {
    type: "invalid_request_error",
    message: "Your bank declined the transfer",
  }
) =>
  ({
    object: {
      id: "pi_1",
      metadata,
      payment_method_types: ["card", "link", "us_bank_account"],
      last_payment_error: err,
    },
  }) as any;

const bank_bounce = (type = "us_bank_account") =>
  failed(
    { order_id: ORDER_ID },
    {
      type: "card_error",
      message: "Account closed",
      payment_method: { type },
    }
  );

const card_decline = () =>
  failed(
    { order_id: ORDER_ID },
    {
      type: "card_error",
      message: "declined",
      payment_method: { type: "card" },
    }
  );

const subs_invoice = (metadata: Record<string, string>, attempt_count = 1) => ({
  data: [
    {
      invoice: {
        attempt_count,
        deleted: false,
        parent: { subscription_details: { metadata } },
      },
    },
  ],
});

const failed_event = (reason: string) =>
  expect.objectContaining({
    type: "payment.failed",
    data: expect.objectContaining({
      id: ORDER_ID,
      status: "failed",
      reason,
    }),
  });

describe("stripe payment_intent.payment_failed → donor email", () => {
  it("names the donor and recipient from the order the intent points at", async () => {
    await handle_intent_failed(failed({ order_id: ORDER_ID }));

    const d = template_mock.mock.calls[0]![0] as any;
    expect(d.donor_first_name).toBe("Ada");
    expect(d.recipient_name).toBe("Freegan Food Foundation");
    expect(d.reason).toBe("Your bank declined the transfer");
    expect(d.reference).toBe(failed({}).object.id);
    expect(send_email_mock).toHaveBeenCalledOnce();
    expect(send_email_mock.mock.calls[0]![0].to).toEqual(["ada@example.org"]);
  });

  it("tells a partner site its one-time payment failed, and a subscription rebill never", async () => {
    await seed_partner_gift();

    await handle_intent_failed(failed({ order_id: ORDER_ID }));
    expect(await events_of(db(), npo_id)).toEqual([
      failed_event("Your bank declined the transfer"),
    ]);
    expect(schedule).toHaveBeenCalledOnce();

    await db().delete(partner_events);
    invoice_payments_list_mock.mockResolvedValue(
      subs_invoice({ order_id: ORDER_ID })
    );
    await handle_intent_failed(failed({}));
    expect(await events_of(db(), npo_id)).toEqual([]);
  });

  // stripe does not order events: a failed attempt the donor retried past can
  // be handled after the success, and its event would take the later seq
  it("tells a partner site nothing of a failure handled after the payment settled", async () => {
    await seed_partner_gift();
    await db().insert(donation_settlements).values({
      donation_id: ORDER_ID,
      sttl_id: "ch_1",
      date: "2026-01-01T00:00:00.000Z",
      currency: "USD",
      net: 95,
      fee: 5,
    });

    await handle_intent_failed(failed({ order_id: ORDER_ID }));

    expect(await events_of(db(), npo_id)).toEqual([]);
    expect(send_email_mock).toHaveBeenCalledOnce();
  });

  it("greets a donor who left no name instead of throwing", async () => {
    await reseed_donor(null);

    await handle_intent_failed(failed({ order_id: ORDER_ID }));

    const d = template_mock.mock.calls[0]![0] as any;
    expect(d.donor_first_name).toBe("Donor");
    expect(send_email_mock).toHaveBeenCalledOnce();
  });

  // blank and space-led names must not greet as "Hi ,"
  it.each([
    ["", "Donor"],
    ["   ", "Donor"],
    ["  Ada Lovelace", "Ada"],
  ])("greets %j as %j", async (from_name, expected) => {
    await reseed_donor(from_name);

    await handle_intent_failed(failed({ order_id: ORDER_ID }));

    const d = template_mock.mock.calls[0]![0] as any;
    expect(d.donor_first_name).toBe(expected);
  });

  it("takes the order id off the invoice when a subscription rebill fails", async () => {
    invoice_payments_list_mock.mockResolvedValue(
      subs_invoice({ order_id: ORDER_ID })
    );

    // subs intents carry an empty metadata object — the id is on the invoice's
    // subscription_details
    await handle_intent_failed(failed({}));

    expect(send_email_mock).toHaveBeenCalledOnce();
    expect(send_email_mock.mock.calls[0]![0].to).toEqual(["ada@example.org"]);
  });

  it("stays out of the way of a card error the form already showed", async () => {
    await handle_intent_failed(card_decline());

    expect(send_email_mock).not.toHaveBeenCalled();
  });

  // a bank debit that bounces days later is not a decline the form showed: it
  // is final, so the partner site is told, and the donor is not mailed
  it.each([
    "us_bank_account",
    "acss_debit",
    "au_becs_debit",
    "bacs_debit",
    "sepa_debit",
  ])("tells a partner site a bounced %s debit failed", async (type) => {
    await seed_partner_gift();

    await handle_intent_failed(bank_bounce(type));

    expect(await events_of(db(), npo_id)).toEqual([
      failed_event("Account closed"),
    ]);
    expect(schedule).toHaveBeenCalledOnce();
    expect(send_email_mock).not.toHaveBeenCalled();
  });

  it('gives a partner site the reason "bank" for a bounce stripe sent no message for', async () => {
    await seed_partner_gift();

    await handle_intent_failed(
      failed(
        { order_id: ORDER_ID },
        { type: "card_error", payment_method: { type: "sepa_debit" } }
      )
    );

    expect(await events_of(db(), npo_id)).toEqual([failed_event("bank")]);
  });

  it('gives a partner site the reason "payment_failed" for a failure stripe sent no message for', async () => {
    await seed_partner_gift();

    await handle_intent_failed(failed({ order_id: ORDER_ID }, null));

    expect(await events_of(db(), npo_id)).toEqual([
      failed_event("payment_failed"),
    ]);
  });

  it.each([
    ["a bank bounce", () => bank_bounce()],
    ["a plain failure", () => failed({ order_id: ORDER_ID })],
  ])(
    "writes and pushes nothing for %s on a gift no partner made",
    async (_, make) => {
      await handle_intent_failed(make());

      expect(await events_of(db(), npo_id)).toEqual([]);
      expect(schedule).not.toHaveBeenCalled();
    }
  );

  // the second reason is swallowed with it: the dedupe key is per payment
  it("writes one event and pushes once when the same bounce is delivered twice", async () => {
    await seed_partner_gift();

    await handle_intent_failed(bank_bounce());
    await expect(handle_intent_failed(bank_bounce())).resolves.toBeUndefined();

    expect(await events_of(db(), npo_id)).toEqual([
      failed_event("Account closed"),
    ]);
    expect(schedule).toHaveBeenCalledOnce();
  });

  // only the processor's word is reported, so the reconcile pass has no state
  // of ours to rebuild a lost write from: stripe's redelivery is the retry
  it("fails a bounced debit's delivery whose event can't be written, and writes it on the redelivery", async () => {
    await seed_partner_gift();

    await expect(
      with_events_broken(db(), () => handle_intent_failed(bank_bounce()))
    ).rejects.toThrow();
    expect(await events_of(db(), npo_id)).toEqual([]);

    await handle_intent_failed(bank_bounce());
    expect(await events_of(db(), npo_id)).toEqual([
      failed_event("Account closed"),
    ]);
  });

  it("mails the donor on the redelivery only, when the event can't be written", async () => {
    await seed_partner_gift();

    await expect(
      with_events_broken(db(), () =>
        handle_intent_failed(failed({ order_id: ORDER_ID }))
      )
    ).rejects.toThrow();
    expect(send_email_mock).not.toHaveBeenCalled();

    await handle_intent_failed(failed({ order_id: ORDER_ID }));
    expect(send_email_mock).toHaveBeenCalledOnce();
    expect(await events_of(db(), npo_id)).toHaveLength(1);
  });

  it("mails the donor of a gift no partner made through a db hiccup on the partner write", async () => {
    test_db.fail_tx = true;

    await handle_intent_failed(failed({ order_id: ORDER_ID }));

    expect(send_email_mock).toHaveBeenCalledOnce();
  });

  it("fails a partner gift's delivery on a db hiccup, so stripe redelivers it", async () => {
    await seed_partner_gift();
    test_db.fail_tx = true;

    await expect(
      handle_intent_failed(failed({ order_id: ORDER_ID }))
    ).rejects.toThrow("db hiccup");
    expect(send_email_mock).not.toHaveBeenCalled();
  });

  it("writes no event for a card decline the donor can retry", async () => {
    await seed_partner_gift();

    await handle_intent_failed(card_decline());

    expect(await events_of(db(), npo_id)).toEqual([]);
  });

  // an off-session subscription charge has no form open to show it
  it("tells the donor when a card declines a subscription charge", async () => {
    invoice_payments_list_mock.mockResolvedValue(
      subs_invoice({ order_id: ORDER_ID })
    );

    await handle_intent_failed(
      failed({}, { type: "card_error", message: "Your card was declined." })
    );

    expect(send_email_mock).toHaveBeenCalledOnce();
    const d = template_mock.mock.calls[0]![0] as any;
    expect(d.reason).toBe("Your card was declined.");
  });

  // stripe retries a failed invoice and each attempt fails its own intent
  it("mails once per failed invoice, not on each retry of it", async () => {
    invoice_payments_list_mock.mockResolvedValue(
      subs_invoice({ order_id: ORDER_ID }, 2)
    );

    await handle_intent_failed(
      failed({}, { type: "card_error", message: "Your card was declined." })
    );

    expect(send_email_mock).not.toHaveBeenCalled();
  });

  it("refuses to mail on an order id that names no donation", async () => {
    const other = "0195c1f0-0000-7000-8000-000000000000";

    await expect(
      handle_intent_failed(failed({ order_id: other }))
    ).rejects.toThrow(other);
    expect(send_email_mock).not.toHaveBeenCalled();
  });
});

describe("stripe setup_intent.setup_failed → donor email", () => {
  const setup_failed = () =>
    ({
      object: {
        id: "seti_1",
        metadata: { order_id: ORDER_ID },
        last_setup_error: { type: "api_error", message: "mandate refused" },
      },
    }) as any;

  // send_email swallows its own failures — a wrong address fails silently
  it("addresses the donor from the order row, not from stripe metadata", async () => {
    await handle_setup_intent_failed(setup_failed());

    expect(send_email_mock).toHaveBeenCalledOnce();
    expect(send_email_mock.mock.calls[0]![0].to).toEqual(["ada@example.org"]);
  });

  it("gives the donor stripe's reason and the setup's id to quote", async () => {
    const { donation_error } =
      await vi.importActual<typeof import("emails")>("emails");
    template_mock.mockImplementationOnce(donation_error.template as any);

    await handle_setup_intent_failed(setup_failed());

    const { node } = send_email_mock.mock.calls[0]![0];
    const text = await render(node, { plainText: true });
    expect(text).toMatch(/^Hi Ada,$/m);
    expect(text).toContain("mandate refused");
    expect(text).toContain("Reference: seti_1");
  });

  it.each([
    ["", "Donor"],
    ["   ", "Donor"],
    [null, "Donor"],
    ["  Ada Lovelace", "Ada"],
  ])("greets %j as %j", async (from_name, expected) => {
    await reseed_donor(from_name);

    await handle_setup_intent_failed(setup_failed());

    const d = template_mock.mock.calls[0]![0] as any;
    expect(d.donor_first_name).toBe(expected);
  });
});
