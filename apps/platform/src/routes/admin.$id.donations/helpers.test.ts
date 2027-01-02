import { describe, expect, test } from "vitest";
import type { INpoDonation } from "$/pg/queries/dist";
import { origin_text, to_csv_row, to_row } from "./helpers";

describe("origin_text", () => {
  test("names the widget and Better Giving page channels", () => {
    expect(origin_text("bg-widget")).toBe("Donation Form");
    expect(origin_text("bg-marketplace")).toBe("Better Giving page");
  });
});

const dist: INpoDonation = {
  id: "dist-1",
  donation_id: "don-1",
  status: "settled",
  date_created: "2026-08-01T00:00:00.000Z",
  to_id: 1,
  to_name: "Npo",
  to_fiscal_sponsored: false,
  amount: 15,
  amount_usd: 15,
  amount_denom: "USD",
  net: 14.325,
  fee_base: 0.225,
  fee_fsa: 0,
  fee_processing: 0.45,
  fee_allowance: 0,
  fee_allowance_excess: 0,
  fund_id: null,
  alloc: { cash: 100, liq: 0, lock: 0 },
  refund_status: null,
  refund_error: null,
  notice_claimed_at: null,
  notice_sent_at: null,
  metric_counted_at: null,
  hooks_sent_at: null,
  stripe_routed_to: null,
  stripe_transfer_id: null,
  stripe_transfer_created_at: null,
  refunds_cut_share: null,
  settled_net: null,
  donation_status: "settled",
  frequency: "one-time",
  via: "stripe",
  source: "bg-marketplace",
  form_id: null,
  form_name: null,
  form_tag: null,
  program_id: null,
  program_name: null,
  owed_back: false,
  owed_open: false,
  from_email: "jane@example.com",
  from_name: "Jane Doe",
  from_company: null,
  from_addr: null,
  sttl_id: null,
  sttl_date: null,
  sttl_currency: null,
};

describe("to_csv_row's stripe payout", () => {
  const routed = {
    ...dist,
    stripe_routed_to: "acct_1",
    date_created: new Date().toISOString(),
  };

  test("a pooled dist has none, so its allocation stands", () => {
    expect(to_csv_row(dist)).toMatchObject({
      stripe_payout: undefined,
      allocation: { cash: 100, liq: 0, lock: 0 },
    });
  });

  test("a routed dist with its transfer was paid out", () => {
    const row = to_csv_row({ ...routed, stripe_transfer_id: "tr_1" });
    expect(row.stripe_payout).toBe("paid");
  });

  test("a routed dist with no transfer yet is sending", () => {
    expect(to_csv_row(routed).stripe_payout).toBe("sending");
  });

  test.each(["refunded", "refunded_loss"] as const)(
    "a routed dist %s before its transfer was not sent",
    (status) => {
      expect(to_csv_row({ ...routed, status }).stripe_payout).toBe("not_sent");
    }
  );

  test("a routed dist with no transfer a day on was never sent", () => {
    const row = to_csv_row({
      ...routed,
      date_created: "2026-01-01T00:00:00.000Z",
    });
    expect(row.stripe_payout).toBe("not_sent");
  });

  test("a routed dist refunded after its transfer that the npo owes back stayed in its stripe account", () => {
    const row = to_csv_row({
      ...routed,
      status: "refunded",
      stripe_transfer_id: "tr_1",
      owed_back: true,
      owed_open: true,
    });
    expect(row.stripe_payout).toBe("kept");
  });

  test("a kept routed dist whose owed row is settled reads repaid", () => {
    const row = to_csv_row({
      ...routed,
      status: "refunded",
      stripe_transfer_id: "tr_1",
      owed_back: true,
      owed_open: false,
    });
    expect(row.stripe_payout).toBe("repaid");
  });

  test("a routed dist refunded after its transfer reads fully reversed", () => {
    const row = to_csv_row({
      ...routed,
      status: "refunded",
      stripe_transfer_id: "tr_1",
    });
    expect(row.stripe_payout).toBe("reversed");
  });
});

describe("to_csv_row's cancelled flag", () => {
  test("a reversed duplicate (donation cancelled, dist refunded) is cancelled", () => {
    const row = to_csv_row({
      ...dist,
      status: "refunded",
      donation_status: "cancelled",
    });
    expect(row).toMatchObject({ status: "refunded", cancelled: true });
  });

  test.each(["refunded", "refunded_loss"] as const)(
    "a real %s refund is not cancelled",
    (status) => {
      const row = to_csv_row({ ...dist, status, donation_status: status });
      expect(row.cancelled).toBe(false);
    }
  );

  test("a settled donation is not cancelled", () => {
    expect(to_csv_row(dist).cancelled).toBe(false);
  });

  test("a cancelled donation refunded at a loss is a real refund, not cancelled", () => {
    const row = to_csv_row({
      ...dist,
      status: "refunded_loss",
      donation_status: "cancelled",
    });
    expect(row.cancelled).toBe(false);
  });

  test("a cancelled donation whose dist is still settled is not cancelled", () => {
    const row = to_csv_row({ ...dist, donation_status: "cancelled" });
    expect(row.cancelled).toBe(false);
  });
});

describe("a cancelled duplicate's stripe payout", () => {
  const duplicate = {
    ...dist,
    status: "refunded",
    donation_status: "cancelled",
    stripe_routed_to: "acct_1",
    stripe_transfer_id: "tr_1",
    owed_back: true,
  } satisfies INpoDonation;

  test.each([true, false])(
    "never reads refunded when its owed row is open: %s",
    (owed_open) => {
      const row = to_csv_row({ ...duplicate, owed_open });
      expect(row.stripe_payout).toBe("reversed");
    }
  );

  test("with no transfer it reads not sent", () => {
    const row = to_csv_row({ ...duplicate, stripe_transfer_id: null });
    expect(row.stripe_payout).toBe("not_sent");
  });

  // a loss under a cancelled donation did refund, so the owed row still reads kept or repaid
  test.each([
    [true, "kept"],
    [false, "repaid"],
  ] as const)(
    "a refunded_loss dist (owed open: %s) reads %s",
    (owed_open, payout) => {
      const row = to_csv_row({
        ...duplicate,
        status: "refunded_loss",
        owed_open,
      });
      expect(row.stripe_payout).toBe(payout);
    }
  );
});

describe("to_row's settled gross amount_usd", () => {
  test("excludes donor-covered processing fee on a EUR gift while CSV keeps quoted amount_usd", () => {
    const eur: INpoDonation = {
      ...dist,
      amount: 100,
      amount_denom: "EUR",
      amount_usd: 107.04,
      net: 103.43,
      fee_base: 1.61,
      fee_fsa: 1.48,
      fee_processing: 4.47,
      fee_allowance: 4.47,
    };
    expect(to_row(eur).amount_usd).toBe(106.52);
    expect(to_csv_row(eur).amount_usd).toBe(107.04);
  });

  test("includes processing fee on an uncovered ETH gift while CSV keeps quoted amount_usd", () => {
    const eth: INpoDonation = {
      ...dist,
      amount: 0.005,
      amount_denom: "ETH",
      amount_usd: 13.6,
      net: 12.2,
      fee_base: 0,
      fee_fsa: 0,
      fee_processing: 1.18,
      fee_allowance: 0,
    };
    expect(to_row(eth).amount_usd).toBe(13.38);
    expect(to_csv_row(eth).amount_usd).toBe(13.6);
  });

  test("uses settled_net over cut net after a partial refund", () => {
    expect(
      to_row({
        ...dist,
        amount_usd: 105,
        net: 60,
        settled_net: 100,
        fee_base: 0,
        fee_fsa: 0,
        fee_processing: 3.2,
        fee_allowance: 0,
      }).amount_usd
    ).toBe(103.2);
  });

  test("falls back to quoted amount_usd when net and settled_net are null", () => {
    expect(
      to_row({ ...dist, amount_usd: 15, net: null, settled_net: null })
        .amount_usd
    ).toBe(15);
  });
});
