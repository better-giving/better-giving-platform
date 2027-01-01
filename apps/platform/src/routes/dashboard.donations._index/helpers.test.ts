import { describe, expect, test } from "vitest";
import type { IUserDonation } from "$/pg/queries/donation";
import { to_row } from "./helpers";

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
  test("preserves the UTC ISO timestamp without local-zone formatting", () => {
    const at = "2026-11-30T03:00:00.000Z";
    expect(to_row(sample(at)).date).toBe(at);
  });
});
