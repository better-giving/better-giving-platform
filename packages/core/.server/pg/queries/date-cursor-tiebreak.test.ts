import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { seed_fund, seed_npo, seed_user } from "$/__tests__/fixtures/funds";
import { bal_txs } from "../schema/bal-tx";
import { dists } from "../schema/dist";
import {
  donation_donors,
  donation_recipients,
  donations,
} from "../schema/donation";
import { forms } from "../schema/form";
import { intr_logs } from "../schema/liquid";
import { settlements } from "../schema/payout";
import { referrer_payouts } from "../schema/referrer";
import { loss_logs, rev_logs } from "../schema/revenue";
import { create_test_db, type TestDb } from "../test-utils/pglite";
import { bal_tx_npo_txs, bal_txs_list } from "./bal-tx";
import {
  npo_donations,
  npo_donations_all,
  referrer_donations,
  user_donations,
} from "./dist";
import {
  donation_dons_from,
  user_donations_all,
  user_donations_page,
} from "./donation";
import { forms_owned_by } from "./form";
import { funds_list } from "./fund";
import { encode_date_cursor, encode_date_id_cursor } from "./helpers";
import { intr_log_list } from "./liquid";
import { npo_settlements } from "./payout";
import { referrer_payout_list } from "./referrer";
import { loss_log_list, rev_log_list } from "./revenue";

const current = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../db", () => ({
  db: new Proxy(
    {},
    { get: (_, prop) => (current.db as Record<PropertyKey, unknown>)[prop] }
  ),
}));

const TIE_TS = "2026-07-02T00:00:00.000Z";
const OLD_TS = "2026-07-01T00:00:00.000Z";
// non-sorted order so heap insertion order cannot accidentally pass
const TIE_IDS = ["t2", "t5", "t1", "t4", "t3"];
const EXPECTED_ALL = ["t5", "t4", "t3", "t2", "t1", "o1"];

let test_db: TestDb;
let npo_id: number;
const DONOR_EMAIL = "tiebreak-donor@example.com";
const REFERRER_ID = "REF-TIEBREAK";

async function collect_pages<T extends { id: string }>(
  fetch_page: (next?: string) => Promise<{ items: T[]; next?: string }>
): Promise<string[]> {
  const seen: string[] = [];
  let next: string | undefined;
  let pages = 0;
  do {
    if (++pages > 20) throw new Error("pagination did not terminate");
    const page = await fetch_page(next);
    seen.push(...page.items.map((item) => item.id));
    next = page.next;
  } while (next);
  return seen;
}

beforeAll(async () => {
  test_db = await create_test_db();
  current.db = test_db.db;
  const db = test_db.db;

  await seed_npo(db, {
    registration_number: "EIN-TIE-REF",
    referral_id: REFERRER_ID,
  });
  const npo = (await seed_npo(db, {
    registration_number: "EIN-TIE-NPO",
    referrer_npo: REFERRER_ID,
  }))!;
  npo_id = npo.id;

  const entries = [
    ...TIE_IDS.map((id) => ({ id, ts: TIE_TS })),
    { id: "o1", ts: OLD_TS },
  ];

  await db.insert(donations).values(
    entries.map(({ id, ts }) => ({
      id,
      upusd: 1,
      status: "settled",
      created_at: ts,
      amount_base: 25,
      amount_tip: 0,
      amount_fee_allowance: 0,
      currency: "USD",
      frequency: "one-time",
      source: "bg-marketplace",
      via: "stripe:card",
    }))
  );
  await db.insert(donation_donors).values(
    entries.map(({ id }) => ({
      donation_id: id,
      email: DONOR_EMAIL,
    }))
  );
  await db.insert(donation_recipients).values(
    entries.map(({ id }) => ({
      donation_id: id,
      npo_id,
      name: "Tiebreak NPO",
      type: "npo",
    }))
  );
  await db.insert(dists).values(
    entries.map(({ id, ts }) => ({
      id,
      donation_id: id,
      to_id: npo_id,
      status: "settled" as const,
      date_created: ts,
      amount_denom: "USD",
      net: 25,
    }))
  );

  await db.insert(settlements).values(
    entries.map(({ id, ts }) => ({
      id,
      npo_id,
      date: ts,
      amount: 100,
      status: "outgoing_payment_sent",
    }))
  );

  await db.insert(bal_txs).values(
    entries.map(({ id, ts }) => ({
      id,
      date_created: ts,
      date_updated: ts,
      npo_id,
      account: "lock" as const,
      bal_begin: 100,
      bal_end: 90,
      amount: 10,
      amount_units: 10,
      status: "pending" as const,
    }))
  );

  await db.insert(forms).values(
    entries.map(({ id, ts }) => ({
      id,
      owner_npo_id: npo_id,
      name: `Form ${id}`,
      date_created: ts,
      status: "active",
    }))
  );

  const creator = (await seed_user(db, "funds-tie@example.com"))!;
  for (const { id, ts } of entries) {
    await seed_fund(db, {
      id,
      name: `Fund ${id}`,
      npo_owner: npo_id,
      creator_id: creator.id,
      created_at: ts,
    });
  }

  await db.insert(intr_logs).values(
    entries.map(({ id, ts }) => ({
      id,
      date_created: ts,
      total: 10,
      date_start: OLD_TS,
      date_end: ts,
      alloc: { [String(npo_id)]: 10 },
    }))
  );

  await db.insert(referrer_payouts).values(
    entries.map(({ id, ts }) => ({
      id,
      referrer_npo: REFERRER_ID,
      date: ts,
      amount: 15,
    }))
  );

  await db.insert(rev_logs).values(
    entries.map(({ id, ts }) => ({
      id,
      date: ts,
      donation_id: id,
      npo_id,
      type: "tip" as const,
      gross: 5,
      commission: 0,
      revenue: 5,
      status: "final" as const,
    }))
  );

  await db.insert(loss_logs).values(
    entries.map(({ id, ts }) => ({
      id,
      date: ts,
      donation_id: id,
      dist_id: id,
      npo_id,
      type: "balance_liq" as const,
      amount: 5,
      npo_amount: 5,
      fees_bg: 0,
      fees_processing: 0,
      reason: "test",
    }))
  );
}, 30_000);

afterAll(async () => {
  await test_db?.client.close();
});

describe("dist queries keyset tiebreak", () => {
  test("npo_donations pages same-timestamp rows in (date DESC, id DESC) order matching npo_donations_all", async () => {
    const paged = await collect_pages((next) =>
      npo_donations(npo_id, { limit: 2, next })
    );
    const all = (await npo_donations_all(npo_id)).map((row) => row.id);

    expect(paged).toEqual(EXPECTED_ALL);
    expect(all).toEqual(paged);
  });

  test("user_donations pages same-timestamp rows in (date DESC, id DESC) order", async () => {
    const paged = await collect_pages((next) =>
      user_donations(DONOR_EMAIL, { limit: 2, next })
    );

    expect(paged).toEqual(EXPECTED_ALL);
  });

  test("referrer_donations pages same-timestamp rows in (date DESC, id DESC) order", async () => {
    const paged = await collect_pages((next) =>
      referrer_donations(REFERRER_ID, { limit: 2, next })
    );

    expect(paged).toEqual(EXPECTED_ALL);
  });

  test("npo_donations accepts legacy date-only and trailing-pipe cursors for strictly older rows", async () => {
    const date_only = await npo_donations(npo_id, {
      next: encode_date_cursor(TIE_TS),
    });
    const trailing_pipe = await npo_donations(npo_id, {
      next: encode_date_cursor(`${TIE_TS}|`),
    });

    expect(date_only.items.map((row) => row.id)).toEqual(["o1"]);
    expect(trailing_pipe.items.map((row) => row.id)).toEqual(["o1"]);
  });

  test("encode_date_id_cursor encodes Date and string values and returns undefined when either part is missing", async () => {
    expect(encode_date_id_cursor(null, "t3")).toBeUndefined();
    expect(encode_date_id_cursor(undefined, "t3")).toBeUndefined();
    expect(encode_date_id_cursor(TIE_TS, null)).toBeUndefined();
    expect(encode_date_id_cursor(TIE_TS, "")).toBeUndefined();

    const from_date = encode_date_id_cursor(new Date(TIE_TS), "t3");
    const page = await npo_donations(npo_id, { limit: 2, next: from_date });
    expect(page.items.map((row) => row.id)).toEqual(["t2", "t1"]);
  });
});

describe("other dated list queries keyset tiebreak", () => {
  test("user_donations_page pages same-timestamp rows matching user_donations_all", async () => {
    const paged = await collect_pages((next) =>
      user_donations_page(DONOR_EMAIL, { limit: 2, next })
    );
    const all = (await user_donations_all(DONOR_EMAIL)).map((row) => row.id);

    expect(paged).toEqual(EXPECTED_ALL);
    expect(all).toEqual(paged);
  });

  test("donation_dons_from pages same-timestamp rows in (date DESC, id DESC) order", async () => {
    const paged = await collect_pages((next) =>
      donation_dons_from(DONOR_EMAIL, { limit: 2, next })
    );

    expect(paged).toEqual(EXPECTED_ALL);
  });

  test("npo_settlements pages same-timestamp rows and accepts legacy cursors", async () => {
    const paged = await collect_pages((next) =>
      npo_settlements(npo_id, { limit: 2, next })
    );
    const legacy = await npo_settlements(npo_id, {
      next: encode_date_cursor(TIE_TS),
    });
    const trailing_pipe = await npo_settlements(npo_id, {
      next: encode_date_cursor(`${TIE_TS}|`),
    });

    expect(paged).toEqual(EXPECTED_ALL);
    expect(legacy.items.map((row) => row.id)).toEqual(["o1"]);
    expect(trailing_pipe.items.map((row) => row.id)).toEqual(["o1"]);
  });

  test("bal_tx_npo_txs pages same-timestamp rows in (date DESC, id DESC) order", async () => {
    const paged = await collect_pages((next) =>
      bal_tx_npo_txs(npo_id, "lock", { limit: 2, next })
    );

    expect(paged).toEqual(EXPECTED_ALL);
  });

  test("bal_txs_list pages same-timestamp rows in (date DESC, id DESC) order", async () => {
    const paged = await collect_pages((next) =>
      bal_txs_list({ acc: "lock", status: "pending", limit: 2, next })
    );

    expect(paged).toEqual(EXPECTED_ALL);
  });

  test("forms_owned_by pages same-timestamp rows in (date DESC, id DESC) order", async () => {
    const paged = await collect_pages((next) =>
      forms_owned_by(String(npo_id), { limit: 2, next })
    );

    expect(paged).toEqual(EXPECTED_ALL);
  });

  test("funds_list pages same-timestamp rows in (date DESC, id DESC) order", async () => {
    const paged = await collect_pages((next) => funds_list({ limit: 2, next }));

    expect(paged).toEqual(EXPECTED_ALL);
  });

  test("intr_log_list pages same-timestamp rows in (date DESC, id DESC) order", async () => {
    const paged = await collect_pages((next) =>
      intr_log_list({ limit: 2, next })
    );

    expect(paged).toEqual(EXPECTED_ALL);
  });

  test("referrer_payout_list pages same-timestamp rows in (date DESC, id DESC) order", async () => {
    const paged = await collect_pages((next) =>
      referrer_payout_list(REFERRER_ID, { limit: 2, next })
    );

    expect(paged).toEqual(EXPECTED_ALL);
  });

  test("rev_log_list pages same-timestamp rows in (date DESC, id DESC) order", async () => {
    const paged = await collect_pages((next) =>
      rev_log_list({ limit: 2, next })
    );

    expect(paged).toEqual(EXPECTED_ALL);
  });

  test("loss_log_list pages same-timestamp rows in (date DESC, id DESC) order", async () => {
    const paged = await collect_pages((next) =>
      loss_log_list({ limit: 2, next })
    );

    expect(paged).toEqual(EXPECTED_ALL);
  });
});
