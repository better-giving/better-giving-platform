import type { donation_receipt as dr } from "emails";
import { createFormData } from "remix-hook-form";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { IDonation } from "@/donations";

const user = { email: "donor@test.com" };

vi.mock("#/.server/auth", () => ({ user_ctx: {} }));
vi.mock("#/.server/toast", () => ({
  redirectWithSuccess: vi.fn(() => new Response(null, { status: 302 })),
  dataWithError: vi.fn((_d: unknown, msg: string) => ({ error: msg })),
}));
vi.mock("$/env", () => ({
  app: { npo_id: "1" },
  base_url: "https://staging.example",
}));

const send_email_or_throw = vi.hoisted(() =>
  vi.fn(async (_i: { node: any; to: string[]; subject: string }) => ({
    id: "e-1",
  }))
);
vi.mock("$/email", () => ({ send_email_or_throw }));

const report_error = vi.hoisted(() => vi.fn());
vi.mock("@/errors/report", () => ({ report_error }));

const charge = vi.hoisted(() => ({ amount_refunded: 0 }));
const retrieve_intent = vi.hoisted(() =>
  vi.fn(async (_id: string, _o?: unknown) => ({ latest_charge: charge }))
);
vi.mock("$/kit/stripe", () => ({
  stripe: { paymentIntents: { retrieve: retrieve_intent } },
}));

const store = vi.hoisted(() => ({
  don: null as unknown,
  npos: [] as {
    id: number;
    name: string;
    receipt_msg?: string;
  }[],
  receipt_sent: false,
  refund_statuses: [] as ("completed" | "loss" | "failed")[],
}));
vi.mock("$/pg/queries/donation", () => ({
  donation_get: async () => store.don,
  receipt_was_sent: async () => store.receipt_sent,
}));
vi.mock("$/pg/queries/npo", () => ({
  npo_get: async (id: number) => store.npos.find((n) => n.id === id),
}));
vi.mock("$/pg/queries/partner-payment", () => ({
  partner_gift_get: async () => null,
  partner_gift_url: async () => null,
}));
vi.mock("$/pg/queries/user", () => ({ user_get: async () => undefined }));
vi.mock("$/pg/queries/dist", () => ({
  donation_refund_started: async () => store.refund_statuses.length > 0,
}));

import { redirectWithSuccess } from "#/.server/toast";
import { send_receipts } from "#/routes/api.q-handler.$event/handle-don-receipt/send-receipt";
import { action, loader } from "./api";

const fund_don = (
  to_members: string[],
  o: Partial<Pick<IDonation, "status" | "amount">> = {}
) =>
  ({
    id: "don-1",
    status: "settled",
    to_id: "fund-1",
    to_name: "Climate Fund",
    to_type: "fund",
    to_members,
    from_email: user.email,
    via: "stripe:card",
    created_at: "2026-01-01T00:00:00.000Z",
    amount: { base: 100, tip: 0, fee_allowance: 0 },
    upusd: 1,
    currency: "USD",
    ...o,
  }) as unknown as IDonation;

const npo = (id: number, name: string) => ({ id, name });

const resend = (as = user) =>
  action({
    request: new Request("http://test/dashboard/donations/don-1", {
      method: "POST",
      body: createFormData({
        name: { first: "Ada", last: "Lovelace" },
        address: { street: "1 Main St", complement: "" },
        city: "Springfield",
        postal_code: "12345",
        country: "United States",
        email: user.email,
        us_state: "IL",
        state: "",
      }),
    }),
    params: { id: "don-1" },
    context: { get: () => as },
  } as any);

const read = (as = user) =>
  loader({ params: { id: "don-1" }, context: { get: () => as } } as any);

/** every receipt mailed, as each one's lines print */
const printed = () =>
  send_email_or_throw.mock.calls.map(([i]) =>
    (i.node.props as dr.IData).lines.map((l) => [
      l.name,
      l.amount.value.toFixed(2),
    ])
  );

describe("send_receipts - resending a fund gift's receipt", () => {
  beforeEach(() => {
    send_email_or_throw.mockClear();
  });

  test("names the fund for the whole gift, never its members", async () => {
    // nothing records which members a split meant to pay; the donor gave to
    // the fund, and that is always true
    store.don = fund_don(["10", "11", "12"], {
      amount: { base: 100, tip: 5, fee_allowance: 0 },
    });

    await resend();

    expect(printed()).toEqual([
      [["Climate Fund", "100.00"]],
      [["Better Giving", "5.00"]],
    ]);
    expect(redirectWithSuccess).toHaveBeenLastCalledWith("..", "Receipts sent");
    // links in the mail point at this deployment, not production
    expect(send_email_or_throw.mock.calls[0]![0].node.props.base_url).toBe(
      "https://staging.example"
    );
  });
});

describe("resending a refunded gift's receipts", () => {
  beforeEach(() => {
    send_email_or_throw.mockClear();
  });

  test.each(["refunded", "refunded_loss"] as const)(
    "a %s gift mails nothing and says why",
    async (status) => {
      store.don = fund_don(["10", "12"], {
        status,
        amount: { base: 100, tip: 5, fee_allowance: 0 },
      });

      const res = await resend();

      expect(send_email_or_throw).not.toHaveBeenCalled();
      expect(res).toEqual({
        error: "This donation was refunded, so it has no tax receipt to send.",
      });
    }
  );
});

describe("resending an unsettled gift's receipts", () => {
  beforeEach(() => {
    send_email_or_throw.mockClear();
    retrieve_intent.mockClear();
    store.refund_statuses = [];
    store.receipt_sent = false;
  });

  test.each([
    "created",
    "intent",
    "expired",
    "confirmed",
    "failed",
    "cancelled",
  ] as const)(
    "sends no receipt and explains why (status: %s)",
    async (status) => {
      store.don = {
        ...fund_don(["10", "12"], {
          status,
          amount: { base: 100, tip: 5, fee_allowance: 0 },
        }),
        settlement:
          status === "confirmed"
            ? {
                id: "pi_1",
                date: "2026-01-01",
                currency: "USD",
                net: 97,
                fee: 3,
              }
            : undefined,
      } as IDonation;

      const res = await resend();

      expect(send_email_or_throw).not.toHaveBeenCalled();
      expect(retrieve_intent).not.toHaveBeenCalled();
      expect(res).toMatchObject({
        errors: {
          root: {
            server: {
              message: expect.stringContaining("until this donation settles"),
            },
          },
        },
      });
    }
  );
});

describe("resending a gift a refund has started on", () => {
  beforeEach(() => {
    send_email_or_throw.mockClear();
    store.don = fund_don(["10", "12"], {
      amount: { base: 100, tip: 5, fee_allowance: 0 },
    });
  });

  test.each([
    ["one dist returned, the other's reversal failed", ["completed", "failed"]],
    ["every dist returned, donation still settled", ["completed", "completed"]],
  ] as const)("%s: mails nothing and says why", async (_, statuses) => {
    store.refund_statuses = [...statuses];

    const res = await resend();

    expect(send_email_or_throw).not.toHaveBeenCalled();
    expect(res).toEqual({
      error:
        "This donation is being refunded, so it has no tax receipt to send.",
    });
  });
});

describe("resending a stripe gift", () => {
  beforeEach(() => {
    send_email_or_throw.mockClear();
    retrieve_intent.mockClear();
    report_error.mockClear();
    store.refund_statuses = [];
    store.don = {
      ...fund_don(["10"]),
      settlement: {
        id: "pi_1",
        date: "2026-01-01",
        currency: "USD",
        net: 97,
        fee: 3,
      },
    } as IDonation;
  });

  test("a partly refunded charge mails nothing and says why", async () => {
    // a partial refund only alerts finance: nothing on the donation or its
    // dists says the full amount no longer stands
    charge.amount_refunded = 2500;

    const res = await resend();

    expect(retrieve_intent).toHaveBeenCalledWith("pi_1", {
      expand: ["latest_charge"],
    });
    expect(send_email_or_throw).not.toHaveBeenCalled();
    expect(res).toEqual({
      error:
        "This donation was partly refunded, so we can't resend its original receipt. Contact support for an updated one.",
    });
  });

  test("a charge stripe won't return mails nothing, and is reported", async () => {
    const outage = new Error("stripe unavailable");
    retrieve_intent.mockRejectedValueOnce(outage);

    const res = await resend();

    expect(send_email_or_throw).not.toHaveBeenCalled();
    expect(res).toEqual({
      error:
        "We couldn't check this donation's refund status. Please try again.",
    });
    expect(report_error).toHaveBeenCalledWith(outage, expect.anything());
  });

  test("an unrefunded charge gets its receipt", async () => {
    charge.amount_refunded = 0;

    await resend();

    expect(printed()).toEqual([[["Climate Fund", "100.00"]]]);
  });
});

describe("a resend that fails", () => {
  beforeEach(() => {
    send_email_or_throw.mockClear();
    report_error.mockClear();
    store.refund_statuses = [];
    store.don = fund_don(["10"]);
  });

  test("a mail the provider refused says so instead of 'Receipt sent'", async () => {
    const refused = new Error("550");
    send_email_or_throw.mockRejectedValueOnce(refused);

    const res = await resend();

    expect(res).toEqual({
      error: "We couldn't send your receipt. Please try again.",
    });
    // reported here too: a render error never reaches `send_email`'s report
    expect(report_error).toHaveBeenCalledWith(refused, expect.anything());
  });

  test("a refused tip receipt says so, though the gift's went out", async () => {
    store.don = fund_don(["10"], {
      amount: { base: 100, tip: 5, fee_allowance: 0 },
    });
    send_email_or_throw
      .mockResolvedValueOnce({ id: "e-1" })
      .mockRejectedValueOnce(new Error("550"));

    expect(await resend()).toEqual({
      error: "We couldn't send all your receipts. Please try again.",
    });
  });

  test("a gift to a nonprofit that no longer exists says so in place, and is reported", async () => {
    store.don = { ...fund_don([]), to_id: "99", to_type: "npo" } as IDonation;

    const res = await resend();

    expect(res).toEqual({
      error: "We couldn't build your receipt. Please contact support.",
    });
    expect(send_email_or_throw).not.toHaveBeenCalled();
    expect(report_error).toHaveBeenCalledWith(
      expect.objectContaining({ name: "NpoNotFoundError" }),
      expect.anything()
    );
  });
});

describe("the resend and the queue send", () => {
  beforeEach(() => {
    send_email_or_throw.mockClear();
    store.refund_statuses = [];
    store.npos = [
      npo(1, "Better Giving"),
      { ...npo(12, "Gamma"), receipt_msg: "Thank you from Gamma." },
    ];
  });

  const tipped = { base: 100, tip: 5, fee_allowance: 0 };
  const npo_don = (to_id: string, to_name: string) =>
    ({
      ...fund_don([], { amount: tipped }),
      to_id,
      to_name,
      to_type: "npo",
      program: { id: "p-1", name: "School Lunches" },
    }) as IDonation;

  test.each([
    ["a tipped nonprofit gift to a program", npo_don("12", "Gamma"), "Gamma"],
    [
      "a tipped gift to better giving itself",
      npo_don("1", "Better Giving Inc"),
      "Better Giving",
    ],
  ])("%s gets the same two receipts either way", async (_, d, to_name) => {
    store.don = d;

    await resend();
    await send_receipts(d);

    // the donor the resend prints comes from its form, not the donation
    const receipts = send_email_or_throw.mock.calls.map(([i]) => {
      const { from: _from, ...r } = i.node.props as dr.IData;
      return r;
    });
    const resent = receipts.slice(0, 2);
    expect(resent.map((r) => [r.to_name, r.amount.value])).toEqual([
      [to_name, 100],
      ["Better Giving", 5],
    ]);
    expect(receipts.slice(2)).toEqual(resent);
  });
});

describe("whose donation it is", () => {
  const stranger = { email: "someone.else@test.com" };

  beforeEach(() => {
    send_email_or_throw.mockClear();
    store.refund_statuses = [];
    charge.amount_refunded = 0;
    store.don = fund_don(["10"]);
  });

  test("another user's donation is forbidden and mails nothing", async () => {
    // the resend mails a tax receipt carrying whatever name and address the
    // form was given, so a held donation id must not be enough
    await expect(resend(stranger)).rejects.toMatchObject({ status: 403 });
    expect(send_email_or_throw).not.toHaveBeenCalled();
  });

  // a returned Response reaches the page as its data: a blank receipt form,
  // and a Send that does nothing
  test("another user's donation can't be read", async () => {
    await expect(read(stranger)).rejects.toMatchObject({ status: 403 });
  });

  test("a donation that doesn't exist is not found, to read or to resend", async () => {
    store.don = null;

    await expect(read()).rejects.toMatchObject({ status: 404 });
    await expect(resend()).rejects.toMatchObject({ status: 404 });
    expect(send_email_or_throw).not.toHaveBeenCalled();
  });

  test("a differently-cased owner email still gets the receipt", async () => {
    store.don = { ...fund_don(["10"]), from_email: "Donor@Test.COM" };
    const signed_in = { email: "DONOR@test.com" };

    expect(await read(signed_in)).toEqual({
      first_name: "",
      last_name: "",
      email: signed_in.email,
    });
    await resend(signed_in);

    expect(send_email_or_throw).toHaveBeenCalledOnce();
    expect(send_email_or_throw.mock.calls[0]![0].to).toEqual([
      "Donor@Test.COM",
    ]);
  });
});

describe("send_receipts - resending a bank gift's receipt", () => {
  const bank_don = (via: "wire" | "ach") => ({
    ...fund_don([]),
    via,
    from_name: "Example Foundation",
  });
  beforeEach(() => {
    send_email_or_throw.mockClear();
    store.don = bank_don("wire");
    store.receipt_sent = false;
    store.refund_statuses = [];
    charge.amount_refunded = 0;
  });

  test.each(["wire", "ach"] as const)(
    "for %s, names the recorded donor for both full_name and first_name, not the person signed in",
    async (via) => {
      store.don = bank_don(via);
      store.receipt_sent = true;
      const res = await resend();
      expect(res).toBeInstanceOf(Response);
      expect((res as Response).status).toBe(302);
      expect(send_email_or_throw).toHaveBeenCalledOnce();
      const { from } = send_email_or_throw.mock.calls[0]![0].node.props;
      expect(from).toMatchObject({
        full_name: "Example Foundation",
        first_name: "Example Foundation",
      });
    }
  );

  test("is refused when staff never sent a first one", async () => {
    store.receipt_sent = false;
    expect(await resend()).toEqual({
      error: expect.stringMatching(/contact support/i),
    });
    expect(send_email_or_throw).not.toHaveBeenCalled();
  });
});

test("a resent stock gift's receipt names its shares and the day they came", async () => {
  send_email_or_throw.mockClear();
  store.refund_statuses = [];
  store.don = {
    ...fund_don([]),
    via: "stocks",
    created_at: "2026-10-03T00:00:00.000Z",
    stock: { name: "ACME Corporation", ticker: "ACME", shares: 10.5 },
  };

  await resend();

  expect(send_email_or_throw).toHaveBeenCalledOnce();
  expect(send_email_or_throw.mock.calls[0]![0].node.props).toMatchObject({
    stock: "10.5 shares of ACME Corporation (ACME)",
    received_on: "Oct 3, 2026",
  });
});

describe("resending a DAF grant or employer match", () => {
  beforeEach(() => {
    send_email_or_throw.mockClear();
    store.refund_statuses = [];
    store.receipt_sent = true;
  });

  test.each([
    ["daf", /DAF/i],
    ["match", /employer/i],
  ] as const)(
    "a settled %s gift mails nothing and explains why",
    async (via, pattern) => {
      store.don = { ...fund_don([]), via } as IDonation;

      const res = await resend();

      expect(send_email_or_throw).not.toHaveBeenCalled();
      expect(res).toEqual({
        error: expect.stringMatching(pattern),
      });
    }
  );

  test("a settled chariot gift still resends its non-tax donation summary", async () => {
    store.don = { ...fund_don(["10"]), via: "chariot" } as IDonation;

    const res = await resend();

    expect(res).toBeInstanceOf(Response);
    expect((res as Response).status).toBe(302);
    expect(send_email_or_throw).toHaveBeenCalledOnce();
    expect(
      (send_email_or_throw.mock.calls[0]![0].node.props as dr.IData)
        .tax_receipt_id
    ).toBeUndefined();
  });
});
