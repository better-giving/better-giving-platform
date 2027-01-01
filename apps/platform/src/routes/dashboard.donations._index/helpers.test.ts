import { afterEach, describe, expect, test } from "vitest";
import { to_utc_day } from "@/helpers/date";
import type { IUserDonation } from "$/pg/queries/donation";
import { to_row } from "./helpers";

const tz = process.env.TZ;

afterEach(() => {
  if (tz === undefined) delete process.env.TZ;
  else process.env.TZ = tz;
});

const sample = (created_at: string): IUserDonation => ({
  id: "don-1",
  status: "settled",
  dist_status: "settled",
  created_at,
  amount_base: 100,
  upusd: 1,
  currency: "USD",
  frequency: "one-time",
  via: "wire",
  via_extra: null,
  program_id: null,
  program_name: null,
  recipient_name: "Test NPO",
  recipient_id: "1",
  recipient_type: "npo",
});

describe("to_row date", () => {
  test("keeps the UTC ISO timestamp so western viewers see the UTC received day", () => {
    process.env.TZ = "America/Los_Angeles";
    const at = "2026-11-30T03:00:00.000Z";
    const row = to_row(sample(at));

    expect(row.date).toBe(at);
    expect(to_utc_day(row.date)).toBe("Nov 30, 2026");
  });
});
