import { describe, expect, test } from "vitest";
import { in_usd, min_gift_minor, to_major, to_minor, usd_rate } from "./money";

const parts = (
  gift: number,
  gift_fee_cover: number,
  contribution: number,
  contribution_fee_cover: number
) => ({ gift, gift_fee_cover, contribution, contribution_fee_cover });

const ASKED = parts(5000, 150, 750, 22);

describe("a gift stated in usd", () => {
  test.each([
    // €59.22 is $63.39: the parts alone would add up to a cent more
    ["EUR", 0.93423, 1.07040022264325, parts(5351, 161, 803, 24), 6339],
    // the yen has no smaller unit, so 5922 is ¥5,922
    ["JPY", 161.87489999, 0.00617760999427197, parts(3088, 93, 463, 14), 3658],
  ])(
    "%s: the four parts add up to the total, with the rounding on the gift",
    (currency, upusd, rate, usd, total) => {
      expect(usd_rate(currency, upusd)).toBe(rate);
      const got = in_usd(ASKED, currency, rate);
      expect(got).toEqual(usd);
      expect(Object.values(got).reduce((n, x) => n + x, 0)).toBe(total);
    }
  );

  test("one made in usd is stated as it is, whatever the donation row's units are", () => {
    // a crypto donation's units are the coin's
    expect(usd_rate("USD", 0.0000125)).toBe(1);
    expect(in_usd(ASKED, "USD", 1)).toEqual(ASKED);
  });
});

test.each([
  ["USD", 5922, 59.22],
  ["JPY", 5922, 5922],
  ["HUF", 5922, 5922],
])("%s counts its own minor units", (currency, minor, major) => {
  expect(to_major(minor, currency)).toBe(major);
  expect(to_minor(major, currency)).toBe(minor);
});

test.each([
  ["USD", 1, 200],
  ["EUR", 0.93423, 200],
  ["JPY", 161.87489999, 324],
])(
  "the smallest gift in %s is $2 rounded up to a whole unit",
  (currency, upusd, minor) => {
    expect(min_gift_minor(currency, upusd)).toBe(minor);
  }
);
