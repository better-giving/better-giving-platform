import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));

vi.mock("$/pg/db", () => ({
  db: new Proxy(
    {},
    {
      get(_, prop) {
        const real = test_db.current?.db;
        if (!real) throw new Error("test_db not initialized");
        return (real as any)[prop];
      },
    }
  ),
}));

import { encode_date_cursor } from "$/pg/queries/helpers";
import { donations } from "$/pg/schema/donation";
import { create_test_db } from "$/pg/test-utils/pglite";
import { loader } from "./api";

const TIE_TS = "2026-07-02T00:00:00.000Z";
const OLD_TS = "2026-07-01T00:00:00.000Z";
const ELIGIBLE_VIAS = ["cheque", "daf", "stocks", "ach", "wire"] as const;
// non-monotonic insert order so heap order cannot satisfy (created_at DESC, id DESC)
const TIE_IDS = [
  "tie-12",
  "tie-03",
  "tie-25",
  "tie-08",
  "tie-19",
  "tie-01",
  "tie-14",
  "tie-22",
  "tie-06",
  "tie-17",
  "tie-10",
  "tie-24",
  "tie-05",
  "tie-15",
  "tie-02",
  "tie-21",
  "tie-09",
  "tie-18",
  "tie-04",
  "tie-23",
  "tie-11",
  "tie-07",
  "tie-20",
  "tie-13",
  "tie-16",
];
const EXPECTED_ALL = [
  "tie-25",
  "tie-24",
  "tie-23",
  "tie-22",
  "tie-21",
  "tie-20",
  "tie-19",
  "tie-18",
  "tie-17",
  "tie-16",
  "tie-15",
  "tie-14",
  "tie-13",
  "tie-12",
  "tie-11",
  "tie-10",
  "tie-09",
  "tie-08",
  "tie-07",
  "tie-06",
  "tie-05",
  "tie-04",
  "tie-03",
  "tie-02",
  "tie-01",
  "old-1",
];

beforeAll(async () => {
  test_db.current = await create_test_db();
  await test_db.current.db.insert(donations).values(
    [
      ...TIE_IDS.map((id, i) => ({
        id,
        created_at: TIE_TS,
        via: ELIGIBLE_VIAS[i % ELIGIBLE_VIAS.length]!,
      })),
      { id: "old-1", created_at: OLD_TS, via: "ach" },
    ].map(({ id, created_at, via }) => ({
      id,
      upusd: 1,
      status: "settled",
      amount_base: 1,
      amount_tip: 0,
      amount_fee_allowance: 0,
      currency: "USD",
      frequency: "one-time",
      source: "bg-marketplace",
      via,
      created_at,
    }))
  );
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

const fetch_page = (cursor?: string) =>
  loader({
    url: new URL(
      `http://x/platform/donation-settlements${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`
    ),
  } as any);

describe("pagination", () => {
  test("pages >20 same-timestamp rows in (created_at DESC, id DESC) order with no skips or duplicates", async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      if (++pages > 5) throw new Error("pagination did not terminate");
      const page = await fetch_page(cursor ?? undefined);
      seen.push(...page.settlements.map((item) => item.donation_id));
      expect(page.has_more).toBe(page.next_cursor !== null);
      cursor = page.next_cursor;
    } while (cursor);

    expect(pages).toBe(2);
    expect(seen).toEqual(EXPECTED_ALL);
  });

  test("accepts a legacy date-only cursor and returns strictly older rows", async () => {
    const page = await fetch_page(encode_date_cursor(TIE_TS));

    expect(page.settlements.map((item) => item.donation_id)).toEqual(["old-1"]);
    expect(page.has_more).toBe(false);
    expect(page.next_cursor).toBeNull();
  });
});
