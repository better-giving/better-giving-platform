import { describe, expect, test } from "vitest";
import { str_id, to_atomic_c } from "@/helpers/stripe";

describe("to_atomic_c", () => {
  test("scales a 2-decimal currency by 100", () => {
    expect(to_atomic_c("USD")(10.5)).toBe(1050);
    expect(to_atomic_c("EUR")(100)).toBe(10000);
    expect(to_atomic_c("GBP")(1.23)).toBe(123);
    expect(to_atomic_c("CAD")(0.01)).toBe(1);
    expect(to_atomic_c("AUD")(99.99)).toBe(9999);
    expect(to_atomic_c("USD")(19.99)).toBe(1999);
  });

  test("handles currency code case insensitivity", () => {
    expect(to_atomic_c("usd")(10.5)).toBe(1050);
    expect(to_atomic_c("USD")(10.5)).toBe(1050);
    expect(to_atomic_c("UsD")(10.5)).toBe(1050);
    expect(to_atomic_c("jpy")(1000)).toBe(1000);
  });

  test("rounds a fraction of a cent half up", () => {
    expect(to_atomic_c("USD")(10.555)).toBe(1056);
    expect(to_atomic_c("USD")(10.554)).toBe(1055);
    expect(to_atomic_c("USD")(10.556)).toBe(1056);
    expect(to_atomic_c("USD")(10.999)).toBe(1100);
    expect(to_atomic_c("USD")(10.991)).toBe(1099);
    expect(to_atomic_c("USD")(10.001)).toBe(1000);
    expect(to_atomic_c("USD")(0.005)).toBe(1);
    expect(to_atomic_c("USD")(0.004)).toBe(0);
  });

  test("rounds a half cent up even when the multiply lands below it", () => {
    // 1.005 * 100 is 100.49999999999999
    expect(to_atomic_c("USD")(1.005)).toBe(101);

    const down: number[] = [];
    for (let mills = 5; mills <= 200_000; mills += 10) {
      const half_up = (mills + 5) / 10;
      if (to_atomic_c("USD")(mills / 1000) !== half_up) down.push(mills / 1000);
    }
    expect(down).toEqual([]);
  });

  test("handles zero and negative amounts", () => {
    expect(to_atomic_c("USD")(0)).toBe(0);
    expect(to_atomic_c("USD")(-10.5)).toBe(-1050);
    expect(to_atomic_c("JPY")(-100)).toBe(-100);
  });

  test("scaling is exact for every 2-decimal amount", () => {
    // 0.29 * 100 is 28.999999999999996 in binary floating point, so truncating
    // the product charged a cent short on roughly one amount in twenty
    expect(to_atomic_c("USD")(0.29)).toBe(29);
    expect(to_atomic_c("USD")(1.13)).toBe(113);
    expect(to_atomic_c("USD")(2.01)).toBe(201);

    const short: number[] = [];
    for (let cents = 1; cents <= 20_000; cents++) {
      if (to_atomic_c("USD")(cents / 100) !== cents) short.push(cents / 100);
    }
    expect(short).toEqual([]);
  });

  test("charges the whole-cent sum of donation, fee cover and tip", () => {
    // 8 + 1.2 + 0.51 is 9.709999999999999 in binary floating point
    expect(to_atomic_c("USD")(8 + 1.2 + 0.51)).toBe(971);
  });

  test("handles large amounts", () => {
    expect(to_atomic_c("USD")(1000000)).toBe(100000000);
    expect(to_atomic_c("EUR")(999999.99)).toBe(99999999);
    expect(to_atomic_c("JPY")(1000000)).toBe(1000000);
  });

  test("defaults to 2 decimals for unknown currencies", () => {
    expect(to_atomic_c("XXX")(10.5)).toBe(1050);
    expect(to_atomic_c("UNKNOWN")(100)).toBe(10000);
  });

  test("leaves every zero-decimal currency at its face amount", () => {
    const zeroCurrencies = [
      "BIF",
      "CLP",
      "DJF",
      "GNF",
      "JPY",
      "KMF",
      "KRW",
      "MGA",
      "PYG",
      "RWF",
      "VND",
      "VUV",
      "XAF",
      "XOF",
      "XPF",
    ];
    for (const currency of zeroCurrencies) {
      expect(to_atomic_c(currency)(100), currency).toBe(100);
    }
    expect(to_atomic_c("JPY")(1000)).toBe(1000);
    expect(to_atomic_c("KRW")(5000)).toBe(5000);
    expect(to_atomic_c("CLP")(1)).toBe(1);
    expect(to_atomic_c("XOF")(250)).toBe(250);
  });

  test("handles special case currencies", () => {
    // ISK - zero-decimal but represented as two-decimal (always 00)
    // to charge 5 ISK, provide amount value of 500
    expect(to_atomic_c("ISK")(5)).toBe(500);
    expect(to_atomic_c("ISK")(100)).toBe(10000);
    expect(to_atomic_c("ISK")(1)).toBe(100);
    expect(to_atomic_c("ISK")(10.5)).toBe(1100); // rounds to 11, then * 100

    // HUF - zero-decimal for payouts, but represented as two-decimal
    // 10 HUF should be 1000, must be divisible by 100
    expect(to_atomic_c("HUF")(10)).toBe(1000);
    expect(to_atomic_c("HUF")(100)).toBe(10000);
    expect(to_atomic_c("HUF")(10.45)).toBe(1000); // rounds to 10, then * 100

    // TWD - zero-decimal for payouts, but represented as two-decimal
    // 800 TWD should be 80000, must be divisible by 100
    expect(to_atomic_c("TWD")(800)).toBe(80000);
    expect(to_atomic_c("TWD")(100)).toBe(10000);
    expect(to_atomic_c("TWD")(800.45)).toBe(80000); // rounds to 800, then * 100

    // UGX - zero-decimal but represented as two-decimal (always 00)
    // to charge 5 UGX, provide amount value of 500
    expect(to_atomic_c("UGX")(5)).toBe(500);
    expect(to_atomic_c("UGX")(100)).toBe(10000);
    expect(to_atomic_c("UGX")(1)).toBe(100);
    expect(to_atomic_c("UGX")(10.5)).toBe(1100); // rounds to 11, then * 100
  });

  test("special case currencies round to a whole unit", () => {
    // stripe rejects an ISK or UGX amount that doesn't end in 00
    expect(to_atomic_c("ISK")(5.4)).toBe(500);
    expect(to_atomic_c("ISK")(5.6)).toBe(600);
    expect(to_atomic_c("UGX")(5.4)).toBe(500);
    expect(to_atomic_c("UGX")(5.6)).toBe(600);

    // HUF and TWD are held to whole units too
    expect(to_atomic_c("HUF")(10.4)).toBe(1000);
    expect(to_atomic_c("HUF")(10.6)).toBe(1100);
    expect(to_atomic_c("TWD")(100.4)).toBe(10000);
    expect(to_atomic_c("TWD")(100.6)).toBe(10100);
  });

  test("scales three-decimal currencies to thousandths in multiples of 10", () => {
    // Keep the 100 JOD case above the sweep's 50-unit limit.
    expect(to_atomic_c("JOD")(100)).toBe(100000);
    const uncharged: string[] = [];
    for (const c of ["BHD", "JOD", "KWD", "OMR", "TND"]) {
      for (let cents = 1; cents <= 5000; cents++) {
        const atomic = to_atomic_c(c)(cents / 100);
        if (atomic !== cents * 10) uncharged.push(`${c} ${cents / 100}`);
      }
    }
    expect(uncharged).toEqual([]);
  });

  test("three-decimal currencies round a lone thousandth to the hundredth", () => {
    // the amount has to end in 0
    expect(to_atomic_c("KWD")(10.509)).toBe(10510);
    expect(to_atomic_c("KWD")(10.501)).toBe(10500);
  });
});

describe("str_id", () => {
  test("returns string ID when given a string", () => {
    expect(str_id("pm_123abc")).toBe("pm_123abc");
    expect(str_id("card_xyz")).toBe("card_xyz");
  });

  test("extracts ID from object with id property", () => {
    expect(str_id({ id: "pm_123abc" })).toBe("pm_123abc");
    expect(str_id({ id: "card_xyz" })).toBe("card_xyz");
  });

  test("throws error for null input", () => {
    expect(() => str_id(null)).toThrow("invalid payment method ID: null");
  });
});
