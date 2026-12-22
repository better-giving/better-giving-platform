import { describe, expect, it } from "vitest";
import { paid_amount, to_settlement } from "./payment";

const order = { amount: { base: 1, tip: 0, fee_allowance: 0 } };

const payment = (o: Record<string, unknown> = {}) =>
  ({
    payment_id: 5001,
    order_id: "don-1",
    payment_status: "finished",
    parent_payment_id: null,
    actually_paid: 0.4,
    outcome_amount: 990,
    outcome_currency: "usdc",
    fee: { currency: "usdc", depositFee: 1, serviceFee: 4, withdrawalFee: 5 },
    ...o,
  }) as any;

const DATE = "2026-09-15T00:00:00.000Z";

describe("paid_amount", () => {
  it.each([
    { simulate: true, base: 1 },
    { simulate: false, base: 0.4 },
  ])(
    "credits the order's own amount only when simulation is enabled (simulate: $simulate)",
    ({ simulate, base }) => {
      expect(paid_amount(payment(), order, simulate).base).toBe(base);
    }
  );
});

describe("to_settlement", () => {
  it("records net and the three fee parts in usd at their own rates", () => {
    const { value, warnings } = to_settlement(
      payment({
        fee: {
          currency: "btc",
          depositFee: 0.00002,
          serviceFee: 0.00003,
          withdrawalFee: 0.00005,
        },
      }),
      { outcome_usdpu: 1, fee_usdpu: 50_000 },
      1000,
      DATE
    );

    expect(value).toEqual({
      id: "5001",
      date: DATE,
      net: 990,
      fee: expect.closeTo(5),
      currency: "USDC",
    });
    expect(warnings).toEqual([]);
  });

  it("records a zero fee with a warning when the fee currency has no rate", () => {
    const { value, warnings } = to_settlement(
      payment(),
      { outcome_usdpu: 1, fee_usdpu: null },
      1000,
      DATE
    );

    expect(value.fee).toBe(0);
    expect(warnings).toEqual([
      expect.objectContaining({ title: expect.stringMatching(/fee/i) }),
    ]);
  });

  it.each([
    ["under the limit is kept, with no warning", 109, 109, 0],
    ["over the limit is recorded at it, with a warning", 5000, 110, 1],
  ])("a fee %s", (_, depositFee, recorded, warned) => {
    // $1000 arrived and $990 came out: 1000 * 1.1 - 990
    const { value, warnings } = to_settlement(
      payment({
        fee: { currency: "usdc", depositFee, serviceFee: 0, withdrawalFee: 0 },
      }),
      { outcome_usdpu: 1, fee_usdpu: 1 },
      1000,
      DATE
    );

    expect(value.net).toBe(990);
    expect(value.fee).toBeCloseTo(recorded);
    expect(warnings).toHaveLength(warned);
  });

  it("keeps an ordinary fee when the coin fell far below the outcome since it converted", () => {
    const { value, warnings } = to_settlement(
      payment(),
      { outcome_usdpu: 1, fee_usdpu: 1 },
      600,
      DATE
    );

    expect(value.fee).toBe(10);
    expect(warnings).toEqual([]);
  });

  it.each([-5, "abc"])(
    "records a zero fee with a warning when the notice's fee is %s",
    (depositFee) => {
      const { value, warnings } = to_settlement(
        payment({
          fee: {
            currency: "usdc",
            depositFee,
            serviceFee: 0,
            withdrawalFee: 0,
          },
        }),
        { outcome_usdpu: 1, fee_usdpu: 1 },
        1000,
        DATE
      );

      expect(value.fee).toBe(0);
      expect(warnings).toHaveLength(1);
    }
  );

  it("records no fee and no warning for a payload without one", () => {
    const { value, warnings } = to_settlement(
      payment({ fee: null }),
      { outcome_usdpu: 1, fee_usdpu: null },
      1000,
      DATE
    );

    expect(value.fee).toBe(0);
    expect(warnings).toEqual([]);
  });

  it("keeps an outcome token missing from the token map under its own code, with a warning", () => {
    const { value, warnings } = to_settlement(
      payment({ outcome_currency: "zzzusd" }),
      { outcome_usdpu: 1, fee_usdpu: 1 },
      1000,
      DATE
    );

    expect(value.currency).toBe("ZZZUSD");
    expect(warnings).toEqual([
      expect.objectContaining({ title: expect.stringMatching(/token map/i) }),
    ]);
  });
});
