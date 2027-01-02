import { afterEach, describe, expect, test } from "vitest";
import { next_payout_at } from "./balances";

describe("next_payout_at", () => {
  const original_tz = process.env.TZ;

  afterEach(() => {
    if (original_tz === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = original_tz;
    }
  });

  test.each(["UTC", "Asia/Manila", "America/New_York"])(
    "resolves the grants schedule in UTC regardless of host timezone (%s)",
    (tz) => {
      process.env.TZ = tz;

      expect(
        next_payout_at(new Date("2026-11-25T10:00:20.000Z")).toISOString()
      ).toBe("2026-11-26T00:00:00.000Z");
      expect(
        next_payout_at(new Date("2026-11-26T00:00:01.000Z")).toISOString()
      ).toBe("2026-11-29T00:00:00.000Z");
    }
  );
});
