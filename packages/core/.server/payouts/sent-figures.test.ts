import { describe, expect, test } from "vitest";
import { wise_figures } from "./sent-figures";

const usd = {
  source_value: 98.87,
  source_currency: "USD",
  target_value: 98.87,
  target_currency: "USD",
};
const UNKNOWN = {
  arrived_minor: null,
  arrived_currency: null,
  fee_minor: null,
};

describe("wise_figures", () => {
  test.each([
    ["JPY", 14893, 14893],
    ["KWD", 30.375, 30375],
    // two decimals in ISO 4217, though a formatter shows them whole
    ["HUF", 36512.4, 3651240],
    ["IDR", 1612345.67, 161234567],
    ["EUR", 91.42, 9142],
    // 8.2 * 100 drifts to 819.9999999999999
    ["GBP", 8.2, 820],
  ])(
    "%s %d is %i of its minor units",
    (target_currency, target_value, minor) => {
      expect(
        wise_figures(100, { ...usd, target_value, target_currency })
      ).toEqual({
        arrived_minor: minor,
        arrived_currency: target_currency,
        fee_minor: 113,
      });
    }
  );

  test.each([
    [
      "finer than the currency's minor unit",
      { target_value: 14893.5, target_currency: "JPY" },
    ],
    ["zero", { target_value: 0 }],
    ["below zero", { target_value: -1 }],
    ["not a number", { target_value: Number.NaN }],
    ["in no currency", { target_currency: undefined }],
    [
      "in something that is not a currency code",
      { target_currency: "dollars" },
    ],
  ])("an amount sent that is %s is unknown", (_, over) => {
    expect(wise_figures(100, { ...usd, ...over })).toMatchObject({
      arrived_minor: null,
      arrived_currency: null,
    });
  });

  test("a debit in another currency than the payout's says nothing of the fee", () => {
    expect(wise_figures(100, { ...usd, source_currency: "EUR" })).toMatchObject(
      { fee_minor: null }
    );
  });

  test("in usd, a fee that does not make up the difference is unknown", () => {
    expect(wise_figures(100, { ...usd, target_value: 98 })).toEqual({
      arrived_minor: 9800,
      arrived_currency: "USD",
      fee_minor: null,
    });
  });

  test("no figures", () => {
    expect(wise_figures(100, undefined)).toEqual(UNKNOWN);
  });
});
