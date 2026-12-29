import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { seed_npo } from "$/__tests__/fixtures/funds";
import { seed_held, seed_owed } from "$/__tests__/fixtures/owed";
import type { TestDb } from "$/pg/test-utils/pglite";
import {
  seed_hosted_member,
  site_get,
} from "../__tests__/fixtures/partner-dashboard";

const t = vi.hoisted(() => ({ current: null as TestDb | null }));
const stripe = vi.hoisted(() => ({ transfers: { retrieve: vi.fn() } }));
vi.mock("$/pg/db", () => ({
  db: new Proxy({}, { get: (_, p) => Reflect.get(t.current!.db, p) }),
}));
vi.mock("$/kit/stripe", () => ({ stripe }));
vi.mock("$/env", async (io) => {
  const real = await io<typeof import("$/env")>();
  return {
    ...real,
    stripe: { ...real.stripe, connect_routing: true },
    owed_deductions: false,
  };
});
vi.mock("@/terms", async (io) => ({
  ...(await io<typeof import("@/terms")>()),
  TERMS_RECOVERY_FROM: "2026-01-01",
  TERMS_POSTED: "",
}));
vi.mock("@/errors/report", () => ({
  report_error: vi.fn(),
  report_degraded: vi.fn(),
}));

const { create_test_db } = await import("$/pg/test-utils/pglite");
const { encode_date_cursor } = await import("$/pg/queries/helpers");
const { banking_apps } = await import("$/pg/schema/banking");
const { dists } = await import("$/pg/schema/dist");
const { donations } = await import("$/pg/schema/donation");
const { hosted_sites } = await import("$/pg/schema/hosted-sites");
const { npos } = await import("$/pg/schema/npo");
const { owed_amounts, owed_entries, owed_notices } =
  await import("$/pg/schema/owed");
const { partner_members } = await import("$/pg/schema/partner");
const { payouts, settlements } = await import("$/pg/schema/payout");
const { rate_limit_windows } = await import("$/pg/schema/rate-limit");
const payouts_route = await import("./dashboard.payouts");
const grants_route = await import("./dashboard.grants");

const db = () => t.current!.db;

beforeAll(async () => {
  t.current = await create_test_db();
}, 30_000);
afterAll(async () => {
  await t.current?.client.close();
});
beforeEach(async () => {
  vi.clearAllMocks();
  for (const tb of [
    rate_limit_windows,
    partner_members,
    hosted_sites,
    owed_notices,
    owed_amounts,
    payouts,
    settlements,
    dists,
    donations,
    banking_apps,
    npos,
  ])
    await db().delete(tb);
});

/** a hosted nonprofit with no bank that linked a ready stripe account */
const hosted_on_stripe = async () => {
  const npo = (await seed_npo(db(), {
    registration_number: "EIN-SITE",
    stripe_account_id: "acct_site",
    stripe_charges_enabled: true,
    stripe_payouts_enabled: true,
    stripe_details_submitted: true,
  }))!;
  await seed_hosted_member(db(), npo.id);
  return npo.id;
};

const json = async (r: unknown) => {
  const res = r as Response;
  return {
    status: res.status,
    cc: res.headers.get("cache-control"),
    body: await res.json(),
  };
};

const settled_payout = (npo_id: number, i: number) =>
  db()
    .insert(payouts)
    .values({
      id: `paid-${i}`,
      source_id: `liq-source-${i}`,
      npo_id,
      source: "liq",
      date: `2026-07-0${i}T00:00:00.000Z`,
      amount: 5.25,
      type: "settled",
    });

/** a transfer stripe has on record, of a gift routed to the npo's account */
const stripe_transfer = async (
  npo_id: number,
  id: string,
  net: number,
  date: string
) => {
  stripe.transfers.retrieve.mockImplementation(async (tid: string) => ({
    id: tid,
    amount: net * 100,
    amount_reversed: 0,
    created: Date.parse(date) / 1000,
    reversals: { data: [], has_more: false },
  }));
  await db()
    .insert(donations)
    .values({
      id: `don-${id}`,
      upusd: 1,
      status: "settled",
      amount_base: net,
      amount_tip: 0,
      amount_fee_allowance: 0,
      currency: "USD",
      frequency: "one-time",
      source: "bg-marketplace",
      via: "stripe:card",
    });
  await db()
    .insert(dists)
    .values({
      id: `dist-${id}`,
      donation_id: `don-${id}`,
      status: "settled",
      date_created: date,
      to_id: npo_id,
      amount_denom: "USD",
      net,
      stripe_routed_to: "acct_site",
      stripe_transfer_id: id,
      stripe_transfer_created_at: date,
    });
};

describe("GET /dashboard/payouts", () => {
  test("the first page adds the held card and stripe transfers; later pages carry only payouts", async () => {
    const id = await hosted_on_stripe();
    await seed_held(db(), id, 100);
    for (const i of [1, 2, 3]) await settled_payout(id, i);
    await stripe_transfer(id, "tr_1", 90, "2026-07-05T00:00:00.000Z");

    const first = await json(
      await payouts_route.loader(site_get(id, "/dashboard/payouts?limit=2"))
    );

    expect(first.status).toBe(200);
    expect(first.cc).toBe("no-store");
    expect(first.body).toMatchObject({ has_bank: false, bank_pending: false });
    // the held pending payout is on the card, so the bank table pages past it
    expect(first.body.payouts).toEqual([
      {
        id: "paid-3",
        date: "2026-07-03T00:00:00.000Z",
        amount_minor: 525,
        source: "savings",
        reference: expect.stringMatching(/ce-3$/),
        status: "settled",
      },
      expect.objectContaining({ id: "paid-2" }),
    ]);
    expect(first.body.payouts[0].reference).not.toContain("liq-source");
    expect(first.body.held).toMatchObject({
      total_minor: 10000,
      rails: "stripe",
      by_rail: [{ rail: expect.any(String), amount_minor: 10000 }],
    });
    expect(first.body.stripe_sent).toMatchObject({
      items: [
        {
          id: "tr_1",
          date: "2026-07-05T00:00:00.000Z",
          amount_minor: 9000,
          standing: { kind: "paid" },
        },
      ],
      connected: true,
    });
    expect(first.body.next_cursor).toEqual(expect.any(String));

    stripe.transfers.retrieve.mockClear();
    const second = await json(
      await payouts_route.loader(
        site_get(
          id,
          `/dashboard/payouts?limit=2&cursor=${first.body.next_cursor}`
        )
      )
    );

    expect(second.body.payouts.map((p: { id: string }) => p.id)).toEqual([
      "paid-1",
    ]);
    expect(second.body.next_cursor).toBeNull();
    expect(second.body).not.toHaveProperty("held");
    expect(second.body).not.toHaveProperty("stripe_sent");
    expect(stripe.transfers.retrieve).not.toHaveBeenCalled();
  });

  test("a nonprofit with nothing held and no stripe gets null blocks on the first page", async () => {
    const npo = (await seed_npo(db(), { registration_number: "EIN-PLAIN" }))!;
    await seed_hosted_member(db(), npo.id);

    const r = await json(
      await payouts_route.loader(site_get(npo.id, "/dashboard/payouts"))
    );

    expect(r.body).toEqual({
      payouts: [],
      next_cursor: null,
      has_bank: false,
      bank_pending: false,
      bank_in_review: false,
      by_hand: false,
      held: null,
      stripe_sent: null,
    });
  });

  /** gives the nonprofit two payouts and reads them one to a page: both pages */
  const two_pages = async (id: number) => {
    for (const i of [1, 2]) await settled_payout(id, i);
    const page = async (q: string) =>
      (
        await json(
          await payouts_route.loader(
            site_get(id, `/dashboard/payouts?limit=1${q}`)
          )
        )
      ).body;
    const first = await page("");
    const second = await page(`&cursor=${first.next_cursor}`);
    expect(second.payouts).toEqual([expect.objectContaining({ id: "paid-1" })]);
    return [first, second];
  };

  test.each([
    [
      "a default and one under review",
      ["default", "under-review"],
      { has_bank: true, bank_pending: false, bank_in_review: true },
    ],
    [
      "one under review and no default",
      ["under-review"],
      { has_bank: false, bank_pending: true, bank_in_review: true },
    ],
    [
      "a default and none under review",
      ["default"],
      { has_bank: true, bank_pending: false, bank_in_review: false },
    ],
  ] as const)(
    "%s: what the bank flags say on every page",
    async (_, statuses, flags) => {
      const { id } = (await seed_npo(db()))!;
      await seed_hosted_member(db(), id);
      await db()
        .insert(banking_apps)
        .values(
          statuses.map((status, i) => ({
            id: `${301 + i}`,
            npo_id: id,
            status,
          }))
        );

      for (const body of await two_pages(id)) expect(body).toMatchObject(flags);
    }
  );

  test("paid by manual wire: by_hand is true on every page", async () => {
    const { id } = (await seed_npo(db(), { payout_method: "manual_wire" }))!;
    await seed_hosted_member(db(), id);

    for (const body of await two_pages(id)) expect(body.by_hand).toBe(true);
  });

  test("a write is 404", async () => {
    const id = await hosted_on_stripe();
    const r = await json(
      await payouts_route.action(site_get(id, "/dashboard/payouts"))
    );
    expect(r.status).toBe(404);
  });
});

describe("GET /dashboard/grants", () => {
  const grant = (npo_id: number, i: number, status = "outgoing_payment_sent") =>
    db()
      .insert(settlements)
      .values({
        id: `g-${i}`,
        other_id: `wise-${i}`,
        npo_id,
        date: `2026-09-0${i}T00:00:00.000Z`,
        amount: 300.1,
        status,
      });

  test("grants a page at a time, what was owed on the first page only", async () => {
    const id = await hosted_on_stripe();
    await grant(id, 1);
    await grant(id, 2, "charged_back");
    await grant(id, 3, "processing");
    await seed_owed(db(), id, 30.5);

    const first = await json(
      await grants_route.loader(site_get(id, "/dashboard/grants?limit=2"))
    );

    expect(first.cc).toBe("no-store");
    expect(first.body.grants).toEqual([
      {
        id: "g-3",
        date: "2026-09-03T00:00:00.000Z",
        amount_minor: 30010,
        status: "sending",
        charged_back: false,
      },
      expect.objectContaining({
        id: "g-2",
        status: "bounced",
        charged_back: true,
      }),
    ]);
    expect(first.body.owed_history).toEqual([
      expect.objectContaining({
        source: "refund",
        received_minor: 3050,
        outstanding_minor: 3050,
        recoveries: [],
      }),
    ]);

    const second = await json(
      await grants_route.loader(
        site_get(
          id,
          `/dashboard/grants?limit=2&cursor=${first.body.next_cursor}`
        )
      )
    );
    expect(second.body.grants.map((g: { id: string }) => g.id)).toEqual([
      "g-1",
    ]);
    expect(second.body.next_cursor).toBeNull();
    expect(second.body).not.toHaveProperty("owed_history");
  });

  test("a run that recovered what was owed carries its deductions", async () => {
    const id = await hosted_on_stripe();
    await grant(id, 1);
    // a $100 gift refunded after its grant, $30.50 of it owed: the gift's
    // amount and the deducted amount differ, so a swapped source shows
    await db().insert(donations).values({
      id: "don-ded",
      created_at: "2026-08-01T00:00:00.000Z",
      upusd: 1,
      status: "refunded_loss",
      amount_base: 100,
      amount_tip: 0,
      amount_fee_allowance: 0,
      currency: "USD",
      frequency: "one-time",
      source: "bg-marketplace",
      via: "stripe:card",
    });
    const [owed] = await db()
      .insert(owed_amounts)
      .values({
        donation_id: "don-ded",
        npo_id: id,
        source: "refund",
        source_ref: "re_don-ded",
        recorded_at: "2026-09-15T00:00:00.000Z",
        received_usd: 30.5,
      })
      .returning({
        id: owed_amounts.id,
        donation_id: owed_amounts.donation_id,
      });
    await db().insert(owed_notices).values({
      owed_id: owed!.id,
      kind: "recorded",
      created_at: "2026-09-15T00:00:00.000Z",
      sent_at: "2026-09-15T00:00:00.000Z",
    });
    await db().insert(owed_entries).values({
      owed_id: owed!.id,
      kind: "recover",
      usd: 30.5,
      reason: "grant_run",
      ref: "wise-1",
      at: "2026-09-01T00:00:00.000Z",
    });

    const r = await json(
      await grants_route.loader(site_get(id, "/dashboard/grants"))
    );

    expect(r.body.grants).toEqual([
      {
        id: "g-1",
        date: "2026-09-01T00:00:00.000Z",
        amount_minor: 30010,
        status: "settled",
        charged_back: false,
        deductions: {
          gross_minor: 33060,
          net_minor: 30010,
          items: [
            {
              owed_id: owed!.id,
              donation_id: owed!.donation_id,
              gift_date: "2026-08-01T00:00:00.000Z",
              gift_amount: 100,
              gift_currency: "USD",
              amount_minor: 3050,
            },
          ],
        },
      },
    ]);
  });

  test("pages same-timestamp grants deterministically without skips or duplicates", async () => {
    const id = await hosted_on_stripe();
    const tied_ts = "2026-09-02T00:00:00.000Z";
    const old_ts = "2026-09-01T00:00:00.000Z";
    // non-sorted insertion order so heap order cannot pass by chance
    await db()
      .insert(settlements)
      .values(
        [
          { id: "g-2", date: tied_ts },
          { id: "g-5", date: tied_ts },
          { id: "g-1", date: tied_ts },
          { id: "g-4", date: tied_ts },
          { id: "g-3", date: tied_ts },
          { id: "g-old", date: old_ts },
        ].map(({ id: gid, date }) => ({
          id: gid,
          other_id: `wise-${gid}`,
          npo_id: id,
          date,
          amount: 100,
          status: "outgoing_payment_sent",
        }))
      );

    const seen: string[] = [];
    let cursor: string | null = null;
    for (let pages = 0; pages < 10; pages++) {
      const qs = cursor ? `?limit=2&cursor=${cursor}` : "?limit=2";
      const r = await json(
        await grants_route.loader(site_get(id, `/dashboard/grants${qs}`))
      );
      expect(r.status).toBe(200);
      seen.push(...r.body.grants.map((g: { id: string }) => g.id));
      cursor = r.body.next_cursor;
      if (cursor === null) break;
    }

    expect(cursor).toBeNull();
    expect(seen).toEqual(["g-5", "g-4", "g-3", "g-2", "g-1", "g-old"]);
  });

  test("accepts a legacy date-only cursor and returns strictly older grants", async () => {
    const id = await hosted_on_stripe();
    const tied_ts = "2026-09-02T00:00:00.000Z";
    await db()
      .insert(settlements)
      .values([
        {
          id: "g-tied",
          other_id: "wise-tied",
          npo_id: id,
          date: tied_ts,
          amount: 100,
          status: "outgoing_payment_sent",
        },
        {
          id: "g-older",
          other_id: "wise-older",
          npo_id: id,
          date: "2026-09-01T00:00:00.000Z",
          amount: 100,
          status: "outgoing_payment_sent",
        },
      ]);

    const cursor = encode_date_cursor(tied_ts);
    const r = await json(
      await grants_route.loader(
        site_get(id, `/dashboard/grants?cursor=${cursor}`)
      )
    );

    expect(r.status).toBe(200);
    expect(r.body.grants.map((g: { id: string }) => g.id)).toEqual(["g-older"]);
    expect(r.body.next_cursor).toBeNull();
    expect(r.body).not.toHaveProperty("owed_history");
  });

  test.each([
    ["trailing pipe", encode_date_cursor("2026-09-01T00:00:00.000Z|")],
    ["invalid date before pipe", encode_date_cursor("not-a-date|g-1")],
    [
      "impossible calendar date before pipe",
      encode_date_cursor("2026-02-30T00:00:00.000Z|g-1"),
    ],
    ["missing date before pipe", encode_date_cursor("|g-1")],
    [
      "overlong composite cursor",
      encode_date_cursor(`2026-09-01T00:00:00.000Z|${"x".repeat(140)}`),
    ],
    ["NUL byte in id", encode_date_cursor("2026-09-01T00:00:00.000Z|a\x00b")],
    [
      "timezone offset out of Postgres range",
      encode_date_cursor("2026-09-01T00:00:00+16:00|g-1"),
    ],
    ["whitespace-only id", encode_date_cursor("2026-09-01T00:00:00.000Z|   ")],
  ])("rejects malformed composite cursor (%s) with 400", async (_, cursor) => {
    const id = await hosted_on_stripe();

    const r = await json(
      await grants_route.loader(
        site_get(id, `/dashboard/grants?cursor=${cursor}`)
      )
    );

    expect(r.status).toBe(400);
    expect(r.body.code).toBe("invalid_request");
    expect(r.body.errors).toEqual([
      { path: "cursor", message: "is not valid" },
    ]);
  });
});
