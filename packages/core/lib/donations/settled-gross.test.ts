import { describe, expect, test } from "vitest";
import {
  deducted_fee_cents,
  type ISettledGrossInput,
  settled_gross_usd,
} from "./settled-gross";

const zero_fees: Omit<ISettledGrossInput, "net" | "settled_net"> = {
  fee_base: 0,
  fee_fsa: 0,
  fee_processing: 0,
  fee_allowance: 0,
};

describe("settled_gross_usd", () => {
  test("adds processing fee for crypto negative gap (ETH)", () => {
    expect(
      settled_gross_usd({
        ...zero_fees,
        net: 12.2,
        settled_net: null,
        fee_processing: 1.18,
      })
    ).toBe(13.38);
  });

  test("adds processing fee for crypto positive gap (BNBBSC)", () => {
    expect(
      settled_gross_usd({
        ...zero_fees,
        net: 4.4,
        settled_net: null,
        fee_processing: 0.13,
      })
    ).toBe(4.53);
  });

  test("returns net unchanged for zero-fee crypto (BTC)", () => {
    expect(
      settled_gross_usd({
        ...zero_fees,
        net: 9.62,
        settled_net: null,
      })
    ).toBe(9.62);
  });

  test("excludes donor-covered processing fee (EUR)", () => {
    const input: ISettledGrossInput = {
      net: 103.43,
      settled_net: null,
      fee_base: 1.61,
      fee_fsa: 1.48,
      fee_processing: 4.47,
      fee_allowance: 4.47,
    };
    expect(deducted_fee_cents(input)).toBe(309);
    expect(settled_gross_usd(input)).toBe(106.52);
  });

  test("uses settled_net instead of cut net after partial refund", () => {
    expect(
      settled_gross_usd({
        ...zero_fees,
        net: 60,
        settled_net: 100,
        fee_processing: 3.2,
      })
    ).toBe(103.2);
  });

  test("reconciles truncated net with snapped half-up fees", () => {
    expect(
      settled_gross_usd({
        net: 14.325,
        settled_net: null,
        fee_base: 15 * 0.015,
        fee_fsa: 0,
        fee_processing: 0.45,
        fee_allowance: 0,
      })
    ).toBe(15);
  });

  test("returns null when net and settled_net are missing", () => {
    expect(
      settled_gross_usd({
        net: null,
        settled_net: null,
        fee_base: null,
        fee_fsa: null,
        fee_processing: null,
        fee_allowance: null,
      })
    ).toBeNull();
  });
});
