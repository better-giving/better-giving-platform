import { describe, expect, test } from "vitest";
import {
  to_amount,
  to_amount_shares,
  to_receipt,
  to_tip_receipt,
} from "./email";

const values = (xs: { value: number }[]) => xs.map((x) => x.value);
const usds = (xs: { value_usd: number }[]) => xs.map((x) => x.value_usd);
/** summed in the printed unit, so float addition can't fake a match */
const cents = (xs: number[], scale = 100) =>
  xs.reduce((s, x) => s + Math.round(x * scale), 0);

describe("to_amount", () => {
  test.each([
    // a unit worth under 1 usd still prints its iso 4217 minor units
    [25.99, 25.99 * 0.73, "CAD", 25.99, 18.97],
    [500.5, 500.5 * 0.05, "MXN", 500.5, 25.03],
    [5000, 30.886, "JPY", 5000, 30.89],
    [12.34, 12.34, "USD", 12.34, 12.34],
    [10.999, 10.999 / 0.9, "EUR", 10.99, 12.22],
    // the usd rate doesn't determine how many token decimals to show
    [12.345678901, 9.879, "REEF-1", 12.345678901, 9.88],
    [0.005, 500, "BTC", 0.005, 500],
    [0.00019999, 9.879999999999999, "BTC", 0.00019999, 9.88],
    [0.00015, 14.836, "BTC", 0.00015, 14.84],
    [0.00512345678, 512.345678, "BTC", 0.00512346, 512.35],
    [100.37, 25.0925, "DOGE", 100.37, 25.09],
    [12.345678, 12.345678, "USDC", 12.345678, 12.35],
    [500, 1.005, "SNEK", 500, 1.01],
    // a summed amount's binary drift isn't truncated: 0.1 + 0.7 is 0.7999999999999999
    [0.1 + 0.7, 2400, "ETH", 0.8, 2400],
  ] as const)(
    "%s worth %s usd in %s prints %s (%s usd)",
    (amount, usd, denom, expected, expected_usd) => {
      expect(to_amount(amount, usd, denom)).toEqual({
        value: expected,
        currency: denom,
        value_usd: expected_usd,
      });
    }
  );
});

describe("to_amount_shares", () => {
  test("a btc gift's shares print usd that adds up to the whole", () => {
    // 0.001 btc at $100k
    const shares = to_amount_shares(0.001, 100, "BTC", 3);

    expect(usds(shares)).toEqual([33.34, 33.33, 33.33]);
  });

  test("a non-usd gift's usd shares add up to the whole's usd", () => {
    // €100 at 0.9 eur per usd prints approx. 111.11 usd
    const shares = to_amount_shares(100, 100 / 0.9, "EUR", 3);

    expect(usds(shares)).toEqual([37.04, 37.04, 37.03]);
  });

  test("hands the cent a truncated third drops to the first share", () => {
    expect(values(to_amount_shares(100, 100, "USD", 3))).toEqual([
      33.34, 33.33, 33.33,
    ]);
  });

  test("splits a crypto amount in the smallest unit it prints", () => {
    // 4 DOGE per usd prints one decimal
    const shares = to_amount_shares(100, 25, "DOGE", 3);

    expect(values(shares)).toEqual([33.4, 33.3, 33.3]);
    expect(usds(shares)).toEqual([8.34, 8.33, 8.33]);
    expect(shares.every((s) => s.currency === "DOGE")).toBe(true);
  });

  test("splits whole units where the currency prints no decimals", () => {
    expect(values(to_amount_shares(100, 0.001, "SHIB", 3))).toEqual([
      34, 33, 33,
    ]);
  });

  test("a printed total landing above its integer in binary keeps its units", () => {
    // 1.1 * 100 is 110.00000000000001: unrounded, the first share takes a
    // cent that isn't there
    expect(values(to_amount_shares(1.1, 1.1, "USD", 2))).toEqual([0.55, 0.55]);
  });

  test.each([
    [100, 100, "USD", 3],
    [0.29, 0.29, "USD", 2],
    [100, 100 / 0.92, "EUR", 3],
    [100, 25, "DOGE", 7],
    [0.1, 300, "ETH", 3],
    [0.0015, 150, "BTC", 3],
    [0.00019999, 9.88, "BTC", 3],
  ] as const)(
    "%s %s (%s usd) over %s prints what the whole prints",
    (amount, usd, denom, n) => {
      const whole = to_amount(amount, usd, denom);
      const shares = to_amount_shares(amount, usd, denom, n);

      expect(cents(values(shares), 1e8)).toBe(Math.round(whole.value * 1e8));
      expect(cents(usds(shares))).toBe(Math.round(whole.value_usd * 100));
    }
  );
});

describe("to_receipt", () => {
  const don = (
    o: Partial<Parameters<typeof to_receipt>[0]> = {}
  ): Parameters<typeof to_receipt>[0] => ({
    id: "don-1",
    to_id: "fund-1",
    to_name: "Climate Fund",
    to_type: "fund",
    created_at: "2026-01-01T00:00:00.000Z",
    amount: { base: 100, tip: 0, fee_allowance: 0 },
    upusd: 1,
    currency: "USD",
    via: "stripe:card",
    source: "bg-marketplace",
    frequency: "one-time",
    ...o,
  });
  const ctx = {
    from: { first_name: "Ada", full_name: "Ada Lovelace" },
    tax_receipt_id: "R-1",
    bg_npo_id: 1,
    base_url: "https://staging.example",
  };
  const npo = (id: number, name: string) => ({ id, name });
  /** the one recipient `build_receipts` hands over for a fund: the fund itself */
  const fund_receipt = (d: ReturnType<typeof don>) =>
    to_receipt(d, [0], [{ id: 0, name: d.to_name }], ctx);
  /** each line as the receipt prints it, in order */
  const printed = (r: ReturnType<typeof to_receipt>) =>
    r.lines.map((l) => [l.kind, l.name, l.amount.value]);

  test("an untipped npo gift covering its fee: the npo, then the coverage", () => {
    const r = to_receipt(
      don({
        to_id: "20",
        to_name: "Freegan Food Foundation",
        to_type: "npo",
        amount: { base: 50, tip: 0, fee_allowance: 1.75 },
      }),
      [20],
      [npo(20, "Freegan Food Foundation")],
      ctx
    );

    expect(r).toMatchObject({ is_bg: false, is_fund: false });
    expect(r.lines).toEqual([
      {
        kind: "beneficiary",
        name: "Freegan Food Foundation",
        amount: { value: 50, currency: "USD", value_usd: 50 },
        msg: undefined,
        program: undefined,
      },
      {
        kind: "fee",
        name: "Better Giving",
        amount: { value: 1.75, currency: "USD", value_usd: 1.75 },
      },
    ]);
    expect(r.amount).toEqual({
      value: 51.75,
      currency: "USD",
      value_usd: 51.75,
    });
  });

  test("a nonprofit renamed since the gift is listed under the name it was given to", () => {
    const r = to_receipt(
      don({ to_id: "20", to_name: "Freegan Food Foundation", to_type: "npo" }),
      [20],
      [npo(20, "Freegan Food Collective")],
      ctx
    );

    // a tax receipt names the beneficiary as it stood at the time of the gift
    expect(printed(r)).toEqual([
      ["beneficiary", "Freegan Food Foundation", 100],
    ]);
  });

  test("a gift to better giving itself reads as one", () => {
    const r = to_receipt(
      don({
        to_id: "1",
        to_name: "Better Giving Inc",
        to_type: "npo",
        amount: { base: 50, tip: 0, fee_allowance: 0 },
      }),
      [1],
      [npo(1, "Better Giving Inc")],
      ctx
    );

    // the non-bg wording thanks the donor for giving "via Better Giving to
    // Better Giving"
    expect(r.is_bg).toBe(true);
    expect(r.to_name).toBe("Better Giving");
    expect(printed(r)).toEqual([["beneficiary", "Better Giving", 50]]);
  });

  test.each([
    [1, 1, 0.6, "EUR"],
    [100, 3.33, 0.9, "EUR"],
    [0.05, 0.00123, 0.00001, "BTC"],
    [100, 2.9, 4, "DOGE"],
  ] as const)(
    "%s + %s fee at %s %s per usd: the lines add up to the total",
    (base, fee_allowance, upusd, currency) => {
      const r = fund_receipt(
        don({ amount: { base, tip: 5, fee_allowance }, upusd, currency })
      );
      const amounts = r.lines.map((l) => l.amount);

      // the total is what the donor paid but for the tip; a receipt whose rows
      // miss it by a cent reads as money no line accounts for
      const paid = base + fee_allowance;
      expect(r.amount).toEqual(to_amount(paid, paid / upusd, currency));
      expect(cents(usds(amounts))).toBe(Math.round(r.amount.value_usd * 100));
      expect(cents(values(amounts), 1e8)).toBe(
        Math.round(r.amount.value * 1e8)
      );
    }
  );

  test("a fund with no recipient throws rather than sending nothing", () => {
    // an empty receipt would let the caller mark it sent with no gift on it
    expect(() => to_receipt(don(), [], [npo(11, "Beta")], ctx)).toThrow(
      "no recipients for donation don-1"
    );
  });

  test("a tip's receipt is a donation to better giving, for the tip alone", () => {
    const r = to_tip_receipt(
      don({
        to_id: "20",
        to_name: "Freegan Food Foundation",
        to_type: "npo",
        program: { id: "p-1", name: "School Lunches" },
        amount: { base: 100, tip: 5, fee_allowance: 3 },
        upusd: 0.5,
        currency: "EUR",
      }),
      { ...ctx, tax_receipt_id: "R-2" }
    );

    const amount = { value: 5, currency: "EUR", value_usd: 10 };
    expect(r).toMatchObject({
      id: "don-1",
      to_name: "Better Giving",
      is_bg: true,
      is_tip: true,
      amount,
      tax_receipt_id: "R-2",
    });
    // neither the nonprofit nor its program is on it
    expect(r.lines).toEqual([
      { kind: "beneficiary", name: "Better Giving", amount },
    ]);
  });

  test("the gift and tip receipts share a single last satoshi on a direct gift", () => {
    const d = don({
      to_id: "20",
      to_name: "Freegan Food Foundation",
      to_type: "npo",
      currency: "BTC",
      upusd: 0.000033335 / 1.665,
      amount: { base: 0.000166675, tip: 0.000033335, fee_allowance: 0 },
    });
    const gift = to_receipt(d, [20], [npo(20, "Freegan Food Foundation")], ctx);
    const tip = to_tip_receipt(d, { ...ctx, tax_receipt_id: "R-2" });
    expect(gift.amount.value).toBe(0.00016668);
    expect(tip.amount.value).toBe(0.00003333);
    // the original tip is $1.665. converting the displayed satoshis gives $1.66
    expect(tip.amount.value_usd).toBe(1.67);
    expect(cents([gift.amount.value, tip.amount.value], 1e8)).toBe(20001);
  });

  test("a direct Bitcoin gift with fee coverage and a tip keeps eight coin decimals and nearest-cent USD", () => {
    const coin_total = 0.00023238;
    const usd_total = 11.48;
    const upusd = coin_total / usd_total;
    const in_coin = (usd: number) => (usd * coin_total) / usd_total;
    const d = don({
      to_id: "20",
      to_name: "Freegan Food Foundation",
      to_type: "npo",
      currency: "BTC",
      upusd,
      amount: {
        base: in_coin(9.88),
        tip: in_coin(1.48),
        fee_allowance: in_coin(0.12),
      },
    });

    const gift = to_receipt(d, [20], [npo(20, "Freegan Food Foundation")], ctx);
    const tip = to_tip_receipt(d, { ...ctx, tax_receipt_id: "R-2" });

    expect(gift.lines.map((l) => [l.kind, l.amount])).toEqual([
      ["beneficiary", { value: 0.00019999, currency: "BTC", value_usd: 9.88 }],
      ["fee", { value: 0.00000243, currency: "BTC", value_usd: 0.12 }],
    ]);
    expect(gift.amount).toEqual({
      value: 0.00020242,
      currency: "BTC",
      value_usd: 10,
    });
    expect(tip.amount).toEqual({
      value: 0.00002996,
      currency: "BTC",
      value_usd: 1.48,
    });
    expect(cents([gift.amount.value, tip.amount.value], 1e8)).toBe(23238);
    expect(cents([gift.amount.value_usd, tip.amount.value_usd])).toBe(1148);
  });

  test("usd_parts lets a hosted site's settled cents govern the receipt lines and total", () => {
    // splitting $1 three ways leaves a cent. the partner assigns it to the
    // gift, while the receipt would otherwise leave it in the fee
    const d = don({
      to_id: "20",
      to_name: "Freegan Food Foundation",
      to_type: "npo",
      currency: "BTC",
      upusd: 0.00003,
      amount: { base: 0.00001, tip: 0.00001, fee_allowance: 0.00001 },
    });
    const usd_parts = { base: 0.34, fee_allowance: 0.33, tip: 0.33 };

    const gift = to_receipt(d, [20], [npo(20, "Freegan Food Foundation")], {
      ...ctx,
      usd_parts,
    });
    const tip = to_tip_receipt(d, {
      ...ctx,
      tax_receipt_id: "R-2",
      usd_parts,
    });

    expect(gift.lines.map((l) => l.amount.value_usd)).toEqual([0.34, 0.33]);
    expect(gift.amount.value_usd).toBe(0.67);
    expect(tip.amount.value_usd).toBe(0.33);
  });
});
