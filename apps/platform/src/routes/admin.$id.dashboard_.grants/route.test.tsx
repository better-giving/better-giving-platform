import { eq } from "drizzle-orm";
import { createRoutesStub } from "react-router";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { cleanup, render } from "vitest-browser-react";
import type { Locator } from "vitest/browser";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
vi.mock("$/pg/db", () => ({
  db: new Proxy({} as any, {
    get(_, prop) {
      const real = test_db.current?.db;
      if (!real) throw new Error("test_db not initialized");
      return (real as any)[prop];
    },
  }),
}));
vi.mock("#/.server/auth", async () =>
  (await import("$/auth/test-utils")).make_auth_mock()
);
vi.mock("remix-client-cache", () => ({
  CacheRoute: (Component: any) => Component,
  createClientLoaderCache: () => undefined,
}));

import { seed_npo, seed_user } from "$/__tests__/fixtures/funds";
import { admin_ctx } from "$/auth/test-utils";
import type { DbOrTx } from "$/pg/queries/helpers";
import {
  credit_owed,
  record_owed,
  recover_owed,
  write_off_owed,
} from "$/pg/queries/owed";
import { user } from "$/pg/schema/auth";
import { donations } from "$/pg/schema/donation";
import { npos } from "$/pg/schema/npo";
import { owed_amounts } from "$/pg/schema/owed";
import { payouts, settlements } from "$/pg/schema/payout";
import { loss_logs } from "$/pg/schema/revenue";
import { create_test_db } from "$/pg/test-utils/pglite";
import GrantsPage, { loader } from "./route";

const db = () => test_db.current!.db;
const as_db = (x: unknown) => x as DbOrTx;

const GIFT_AT = "2026-11-05T10:00:00.000Z";
const NOW = "2026-11-20T12:00:00.000Z";
const RUN_AT = "2026-11-21T00:00:00.000Z";

let npo_id: number;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  await db().delete(loss_logs);
  await db().delete(owed_amounts);
  await db().delete(payouts);
  await db().delete(settlements);
  await db().delete(donations);
  await db().delete(npos);
  await db().delete(user);
  npo_id = (await seed_npo(db(), { registration_number: "EIN-A" }))!.id;
});

afterEach(async () => {
  await cleanup();
  window.history.replaceState(
    null,
    "",
    window.location.pathname + window.location.search
  );
  window.scrollTo(0, 0);
});

/** the $100 card gift's refund: $90 to the npo plus the $3.20 card fee */
async function refunded(id: string, created_at = GIFT_AT) {
  await db().insert(donations).values({
    id,
    upusd: 1,
    status: "settled",
    amount_base: 100,
    amount_tip: 0,
    amount_fee_allowance: 0,
    currency: "USD",
    frequency: "one-time",
    source: "bg-marketplace",
    via: "stripe:card",
    created_at,
  });
  return record_owed(as_db(db()), {
    donation_id: id,
    party: { npo_id },
    source: "refund",
    source_ref: `re_${id}`,
    received_usd: 90,
    fee_processing_usd: 3.2,
    now: NOW,
  });
}

/** the $100 card gift lost to a dispute: $90 to the npo plus the $3.20 card fee */
async function disputed(id: string) {
  const row = await refunded(id);
  await db()
    .update(owed_amounts)
    .set({ source: "dispute" })
    .where(eq(owed_amounts.donation_id, id));
  return row;
}

/** the dispute won, booked as the takes ledger books a win: one credit per
 * figure, keyed on the dispute */
async function won(id: string, now: string) {
  for (const [reason, usd, ref] of [
    ["dispute_won", 90, `dp_${id}`],
    ["dispute_won_fee", 3.2, `dp_${id}:fee`],
  ] as const) {
    await credit_owed(as_db(db()), {
      donation_id: id,
      party: { npo_id },
      usd,
      reason,
      ref,
      now,
    });
  }
}

/** each line of a history list, in order */
const lines = (list: Locator) =>
  list
    .getByRole("listitem")
    .elements()
    .map((e) => e.textContent);

/** a grant run that sent $60 after recovering $40 of don-2: $100 gross */
async function recovering_grant() {
  await db().insert(settlements).values({
    id: "wise-tx-1",
    other_id: "run-1",
    npo_id,
    date: RUN_AT,
    amount: 60,
    sources: [],
    status: "",
  });
  await recover_owed(as_db(db()), {
    donation_id: "don-2",
    party: { npo_id },
    usd: 40,
    reason: "grant_run",
    ref: "run-1",
    now: RUN_AT,
  });
}

async function render_page() {
  const Stub = createRoutesStub([
    {
      path: "/admin/:id/dashboard/grants",
      Component: GrantsPage as any,
      loader: loader as any,
      middleware: [
        async ({ context }, next) => {
          context.set(admin_ctx, npo_id);
          return next();
        },
      ],
    },
  ]);
  return render(
    <Stub initialEntries={[`/admin/${npo_id}/dashboard/grants`]} />
  );
}

describe("the npo's grant history", () => {
  it("leads back to Dashboard", async () => {
    const screen = await render_page();

    await expect
      .element(screen.getByRole("link", { name: "Dashboard", exact: true }))
      .toHaveAttribute("href", `/admin/${npo_id}/dashboard`);
  });

  const owed_table = (screen: Awaited<ReturnType<typeof render_page>>) =>
    screen
      .getByRole("region", { name: "Amounts owed" })
      .getByRole("table", { name: "Amounts owed" });
  const history_of = (row: Locator) =>
    row.getByRole("list", { name: "History" });

  it("shows a recorded row as owed with its figures and no history", async () => {
    await refunded("don-1");

    const screen = await render_page();

    await expect
      .element(
        screen
          .getByRole("region", { name: "Amounts owed" })
          .getByRole("heading", { level: 2, name: "Amounts owed" })
      )
      .toBeVisible();
    const row = owed_table(screen).getByRole("row", { name: "don-1" });
    await expect.element(row).toMatchTextContent(/Owed/);
    await expect.element(row).toMatchTextContent(/\$90\.00/);
    await expect.element(row).toMatchTextContent(/\$3\.20/);
    await expect.element(row).toMatchTextContent(/\$93\.20/);
    expect(history_of(row).query()).toBeNull();
  });

  it("shows a partly recovered row with what the grant took and what is left", async () => {
    await refunded("don-2");
    await recovering_grant();

    const screen = await render_page();

    const row = owed_table(screen).getByRole("row", { name: "don-2" });
    await expect.element(row).toMatchTextContent(/Partly recovered/);
    await vi.waitFor(() =>
      expect(lines(history_of(row))).toEqual([
        "$40.00 from grant of Nov 21, 2026",
      ])
    );
    await expect.element(row).toMatchTextContent(/\$53\.20/);
  });

  it("shows a credited-back row with the credit's date", async () => {
    await disputed("don-3");
    await won("don-3", "2026-11-22T00:00:00.000Z");

    const screen = await render_page();

    const row = owed_table(screen).getByRole("row", { name: "don-3" });
    await expect.element(row).toMatchTextContent(/Credited back/);
    await vi.waitFor(() =>
      expect(lines(history_of(row))).toEqual([
        "Dispute settled: $93.20 credited back",
        "Most recent credit on Nov 22, 2026",
      ])
    );
  });

  it("shows a waived row with the waiver's total and date", async () => {
    const admin = await seed_user(db(), "ops@better.giving");
    const waived = await refunded("don-4");
    await write_off_owed(as_db(db()), {
      owed_id: waived.id,
      reason: "goodwill",
      actor: admin!.id,
      now: "2026-11-23T00:00:00.000Z",
    });

    const screen = await render_page();

    const row = owed_table(screen).getByRole("row", { name: "don-4" });
    await expect.element(row).toMatchTextContent(/Waived/);
    await vi.waitFor(() =>
      expect(lines(history_of(row))).toEqual([
        "$93.20 waived in total, most recently on Nov 23, 2026",
      ])
    );
  });

  it("shows the recovering grant's gross, deduction and net in the grant's own row", async () => {
    await refunded("don-2");
    await recovering_grant();

    const screen = await render_page();

    const grant = screen.getByRole("row", { name: /Gross/ });
    await expect.element(grant).toMatchTextContent(/Nov 21, 2026/);
    await expect.element(grant).toMatchTextContent(/Gross \$100\.00/);
    await expect.element(grant).toMatchTextContent(/don-2.*-\$40\.00/);
    await expect.element(grant).toMatchTextContent(/Net \$60\.00/);
  });

  it("focuses and highlights the gift's own row without adding a history entry when its deduction is followed", async () => {
    const owed = await refunded("don-2");
    await recovering_grant();
    const screen = await render_page();
    const entries = window.history.length;

    await screen
      .getByRole("row", { name: /Gross/ })
      .getByRole("link", { name: "don-2" })
      .click();

    const header = owed_table(screen).getByRole("rowheader", { name: "don-2" });
    await expect.element(header).toHaveFocus();
    expect(getComputedStyle(header.element()).outlineStyle).toBe("solid");
    expect(window.location.hash).toBe(`#owed-${owed.id}`);
    expect(window.history.length).toBe(entries);
  });

  it("loads the next page of grants with their breakdowns, the history above them unchanged", async () => {
    await refunded("don-2");
    // the oldest grant is the recovering one, so it lands on the second page
    await recovering_grant();
    await db()
      .insert(settlements)
      .values(
        [22, 23, 24, 25, 26].map((day) => ({
          id: `wise-tx-${day}`,
          npo_id,
          date: `2026-11-${day}T00:00:00.000Z`,
          amount: 10,
          sources: [],
          status: "",
        }))
      );

    const screen = await render_page();
    const row = owed_table(screen).getByRole("row", { name: "don-2" });
    await expect.element(row).toMatchTextContent(/Partly recovered/);
    await vi.waitFor(() =>
      expect(lines(history_of(row))).toEqual([
        "$40.00 from grant of Nov 21, 2026",
      ])
    );
    expect(screen.getByRole("row", { name: /Gross/ }).query()).toBeNull();

    await screen.getByRole("button", { name: "View More" }).click();

    const grant = screen.getByRole("row", { name: /Gross/ });
    await expect.element(grant).toMatchTextContent(/Nov 21, 2026/);
    await expect.element(grant).toMatchTextContent(/don-2.*-\$40\.00/);
    expect(lines(history_of(row))).toEqual([
      "$40.00 from grant of Nov 21, 2026",
    ]);
  });

  it("reads a row credited back and then owed again as owed, keeping its credit-back on the line", async () => {
    await disputed("don-5");
    await won("don-5", "2026-11-22T00:00:00.000Z");
    // a later dispute on the same gift takes it whole again, with its fee;
    // the ledger records the gift's live figures, the won one no longer counting
    await record_owed(as_db(db()), {
      donation_id: "don-5",
      party: { npo_id },
      source: "dispute",
      source_ref: "dp_2",
      received_usd: 90,
      fee_processing_usd: 3.2,
      fee_dispute_usd: 15,
      now: "2026-11-24T00:00:00.000Z",
    });

    const screen = await render_page();

    const row = screen
      .getByRole("table", { name: "Amounts owed" })
      .getByRole("row", { name: "don-5" });
    await expect.element(row).toMatchTextContent(/Owed/);
    await vi.waitFor(() =>
      expect(lines(row.getByRole("list", { name: "History" }))).toEqual([
        "Dispute settled: $93.20 credited back",
        "Most recent credit on Nov 22, 2026",
      ])
    );
    // the won dispute's figures are not added back into the gift's
    await expect.element(row).toMatchTextContent(/\$90\.00\$3\.20\$15\.00/);
    await expect.element(row).toMatchTextContent(/\$108\.20$/);
  });

  it("shows a refund that failed after it was recorded as credited back for the failed amount", async () => {
    await refunded("don-6");
    for (const [reason, usd] of [
      ["refund_failed", 90],
      ["refund_failed_fee", 3.2],
    ] as const) {
      await credit_owed(as_db(db()), {
        donation_id: "don-6",
        party: { npo_id },
        usd,
        reason,
        ref: `${reason}:re_don-6`,
        now: "2026-11-22T00:00:00.000Z",
      });
    }

    const screen = await render_page();

    const row = screen
      .getByRole("table", { name: "Amounts owed" })
      .getByRole("row", { name: "don-6" });
    await expect.element(row).toMatchTextContent(/Credited back/);
    await vi.waitFor(() =>
      expect(lines(row.getByRole("list", { name: "History" }))).toEqual([
        "Refund failed: $93.20 credited back",
        "Most recent credit on Nov 22, 2026",
      ])
    );
  });

  it("dates waivers by the latest, never giving their total one waiver's date", async () => {
    const admin = await seed_user(db(), "ops@better.giving");
    const row_of = await disputed("don-7");
    await write_off_owed(as_db(db()), {
      owed_id: row_of.id,
      reason: "goodwill",
      actor: admin!.id,
      now: "2026-11-23T00:00:00.000Z",
    });
    // the dispute's fee lands later, and is waived on its own day
    await record_owed(as_db(db()), {
      donation_id: "don-7",
      party: { npo_id },
      source: "dispute",
      source_ref: "dp_don-7",
      received_usd: 90,
      fee_processing_usd: 3.2,
      fee_dispute_usd: 15,
      now: "2026-11-24T00:00:00.000Z",
    });
    await write_off_owed(as_db(db()), {
      owed_id: row_of.id,
      reason: "goodwill",
      actor: admin!.id,
      now: "2026-11-25T00:00:00.000Z",
    });

    const screen = await render_page();

    const row = screen
      .getByRole("table", { name: "Amounts owed" })
      .getByRole("row", { name: "don-7" });
    await expect.element(row).toMatchTextContent(/Waived/);
    expect(lines(row.getByRole("list", { name: "History" }))).toEqual([
      "$108.20 waived in total, most recently on Nov 25, 2026",
    ]);
  });

  it("shows nothing for a gift made before the effective date", async () => {
    // a second before midnight in New York on TERMS_RECOVERY_FROM
    await refunded("don-before", "2026-10-23T03:59:59.000Z");
    const screen = await render_page();
    await expect.element(screen.getByText("No amounts owed yet")).toBeVisible();
    expect(screen.getByText("don-before").query()).toBeNull();
  });

  it("loads every grant sharing the same timestamp once across pages", async () => {
    const same_date = "2026-11-25T00:00:00.000Z";
    const insert_order = [4, 7, 1, 5, 2, 6, 3];
    await db()
      .insert(settlements)
      .values(
        insert_order.map((i) => ({
          id: `wise-tx-${i}`,
          npo_id,
          date: same_date,
          amount: 10 + i,
          sources: [],
          status: "",
        }))
      );

    const screen = await render_page();
    const amounts = () =>
      screen
        .getByText(/^\$1[1-7]\.00$/)
        .elements()
        .map((el) => el.textContent);

    await vi.waitFor(() => expect(amounts()).toHaveLength(5));
    expect(screen.getByText("$12.00", { exact: true }).query()).toBeNull();
    expect(screen.getByText("$11.00", { exact: true }).query()).toBeNull();
    const view_more = screen.getByRole("button", { name: "View More" });
    await expect.element(view_more).toBeInTheDocument();

    await view_more.click();

    await expect.element(view_more).not.toBeInTheDocument();
    await vi.waitFor(() =>
      expect(amounts()).toEqual([
        "$17.00",
        "$16.00",
        "$15.00",
        "$14.00",
        "$13.00",
        "$12.00",
        "$11.00",
      ])
    );
  });
});
