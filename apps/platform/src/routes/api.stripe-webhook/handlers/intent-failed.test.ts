import { beforeEach, describe, expect, it, vi } from "vitest";

// --- mocks (hoisted) ---

const send_email_mock = vi.hoisted(() => vi.fn());
const template_mock = vi.hoisted(() =>
  vi.fn((_d: any) => ({ node: null, subject: "donation failed" }))
);
const donation_get_mock = vi.hoisted(() => vi.fn());
const invoice_payments_list_mock = vi.hoisted(() => vi.fn());
const settle_state_mock = vi.hoisted(() => vi.fn());

vi.mock("emails", () => ({ donation_error: { template: template_mock } }));
vi.mock("$/email", () => ({ send_email: send_email_mock }));
vi.mock("$/pg/queries/donation", () => ({
  donation_get: donation_get_mock,
  donation_settle_state_locked: settle_state_mock,
}));
const emit_mock = vi.hoisted(() => vi.fn(async (..._a: any[]) => ["msg"]));
const push_mock = vi.hoisted(() => vi.fn(async (..._a: any[]) => {}));
vi.mock("$/pg/db", () => ({
  db: { transaction: (fn: (tx: unknown) => unknown) => fn({ tx: true }) },
}));
vi.mock("$/partner/payment-events", () => ({
  emit_payment_event: emit_mock,
}));
vi.mock("$/partner/events", () => ({ push_events: push_mock }));
vi.mock("#/errors/report", () => ({ report_error: vi.fn() }));
vi.mock("$/kit/stripe", () => ({
  stripe: { invoicePayments: { list: invoice_payments_list_mock } },
}));

const { handle_intent_failed } = await import("./intent-failed");
const { handle_setup_intent_failed } = await import("./setup-intent-failed");

const ORDER_ID = "0195c1f0-4c37-7c1a-b8f1-1f1f0a2f9d3e";

/** the donor identity lives on the order row, not on the intent */
const order = (patch: Record<string, unknown> = {}) => ({
  id: ORDER_ID,
  to_name: "Freegan Food Foundation",
  from_name: "Ada Lovelace",
  from_email: "ada@example.org",
  ...patch,
});

/**
 * a payment intent as the donation-intents route creates it: the only key in
 * `metadata` is `order_id` (see api.donation-intents/stripe/payment-intent.ts).
 */
const failed = (
  metadata: Record<string, string>,
  err: { type: string; message: string } | null = {
    type: "invalid_request_error",
    message: "Your bank declined the transfer",
  }
) =>
  ({
    object: { id: "pi_1", metadata, last_payment_error: err },
  }) as any;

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

beforeEach(() => {
  vi.clearAllMocks();
  template_mock.mockReturnValue({ node: null, subject: "donation failed" });
  send_email_mock.mockResolvedValue(undefined);
  donation_get_mock.mockResolvedValue(order());
  settle_state_mock.mockResolvedValue({ status: "confirmed" });
});

describe("stripe payment_intent.payment_failed → donor email", () => {
  it("names the donor and recipient from the order the intent points at", async () => {
    await handle_intent_failed(failed({ order_id: ORDER_ID }));

    expect(donation_get_mock).toHaveBeenCalledWith(ORDER_ID);
    const d = template_mock.mock.calls[0]![0] as any;
    expect(d.donor_first_name).toBe("Ada");
    expect(d.recipient_name).toBe("Freegan Food Foundation");
    expect(d.error_message).toContain("Your bank declined the transfer");
    expect(send_email_mock).toHaveBeenCalledOnce();
    expect(send_email_mock.mock.calls[0]![0].to).toEqual(["ada@example.org"]);
  });

  it("tells a partner site its one-time payment failed, and a subscription rebill never", async () => {
    await handle_intent_failed(failed({ order_id: ORDER_ID }));
    expect(emit_mock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        donation_id: ORDER_ID,
        type: "payment.failed",
        reason: "Your bank declined the transfer",
      })
    );
    expect(push_mock).toHaveBeenCalledWith(["msg"]);

    emit_mock.mockClear();
    invoice_payments_list_mock.mockResolvedValue(
      subs_invoice({ order_id: ORDER_ID })
    );
    await handle_intent_failed(failed({}));
    expect(emit_mock).not.toHaveBeenCalled();
  });

  // stripe does not order events: a failed attempt the donor retried past can
  // be handled after the success, and its event would take the later seq
  it("tells a partner site nothing of a failure handled after the payment settled", async () => {
    settle_state_mock.mockResolvedValue({ status: "settled", sttl_id: "pi_1" });

    await handle_intent_failed(failed({ order_id: ORDER_ID }));

    expect(settle_state_mock).toHaveBeenCalledWith(expect.anything(), ORDER_ID);
    expect(emit_mock).not.toHaveBeenCalled();
    expect(send_email_mock).toHaveBeenCalledOnce();
  });

  it("reads the settlement under the lock the event is written in", async () => {
    await handle_intent_failed(failed({ order_id: ORDER_ID }));

    const locked_in = settle_state_mock.mock.calls[0]![0];
    expect(emit_mock.mock.calls[0]![0]).toBe(locked_in);
  });

  it("throws when the event can't be written, so stripe redelivers it, and mails the donor on the redelivery only", async () => {
    emit_mock.mockRejectedValueOnce(new Error("db down"));

    await expect(
      handle_intent_failed(failed({ order_id: ORDER_ID }))
    ).rejects.toThrow("db down");
    expect(send_email_mock).not.toHaveBeenCalled();

    await handle_intent_failed(failed({ order_id: ORDER_ID }));
    expect(send_email_mock).toHaveBeenCalledOnce();
  });

  it("greets a donor who left no name instead of throwing", async () => {
    donation_get_mock.mockResolvedValue(order({ from_name: undefined }));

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
    donation_get_mock.mockResolvedValue(order({ from_name }));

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

    expect(donation_get_mock).toHaveBeenCalledWith(ORDER_ID);
    expect(send_email_mock).toHaveBeenCalledOnce();
  });

  it("stays out of the way of a card error the form already showed", async () => {
    await handle_intent_failed(
      failed(
        { order_id: ORDER_ID },
        { type: "card_error", message: "declined" }
      )
    );

    expect(donation_get_mock).not.toHaveBeenCalled();
    expect(send_email_mock).not.toHaveBeenCalled();
  });

  // a bank debit that bounces days later is not a decline the form showed: it
  // is final, so the partner site is told, and the donor is not mailed
  it.each([
    [
      "the intent's payment method types",
      { payment_method_types: ["us_bank_account"] },
    ],
    [
      "the error's payment method",
      {
        last_payment_error: {
          type: "card_error",
          message: "Account closed",
          payment_method: { type: "us_bank_account" },
        },
      },
    ],
  ])(
    "tells a partner site a bounced bank debit failed, by %s",
    async (_, over) => {
      const pi = failed(
        { order_id: ORDER_ID },
        { type: "card_error", message: "Account closed" }
      );
      Object.assign(pi.object, over);

      await handle_intent_failed(pi);

      expect(emit_mock).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          donation_id: ORDER_ID,
          type: "payment.failed",
          reason: "Account closed",
        })
      );
      expect(push_mock).toHaveBeenCalledWith(["msg"]);
      expect(send_email_mock).not.toHaveBeenCalled();
    }
  );

  it("throws when a bounced bank debit's event can't be written, so stripe redelivers it", async () => {
    emit_mock.mockRejectedValueOnce(new Error("db down"));
    const pi = failed(
      { order_id: ORDER_ID },
      { type: "card_error", message: "Account closed" }
    );
    Object.assign(pi.object, { payment_method_types: ["us_bank_account"] });

    await expect(handle_intent_failed(pi)).rejects.toThrow("db down");
  });

  it("writes no event for a card decline the donor can retry", async () => {
    await handle_intent_failed(
      failed(
        { order_id: ORDER_ID },
        { type: "card_error", message: "declined" }
      )
    );

    expect(emit_mock).not.toHaveBeenCalled();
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
    expect(d.error_message).toContain("Your card was declined.");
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
    donation_get_mock.mockResolvedValue(undefined);

    await expect(
      handle_intent_failed(failed({ order_id: ORDER_ID }))
    ).rejects.toThrow(ORDER_ID);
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
});
