import { eq } from "drizzle-orm";
import { render } from "react-email";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { to_row } from "#/routes/dashboard.donations._index/helpers";
import { loader as history } from "#/routes/platform.donation-settlements/api";
import { via_name } from "@/donations/helpers";
import { PLACEHOLDER_EMAIL } from "@/donations/schema";
import { seed_partner } from "$/__tests__/fixtures/partner";
import { doc_args } from "$/__tests__/fixtures/route-args";
import { list_donations } from "$/connector/reads";
import { db } from "$/pg/db";
import { npo_donations } from "$/pg/queries/dist";
import { donation_get, user_donations_page } from "$/pg/queries/donation";
import { held_money } from "$/pg/queries/held-money";
import { user } from "$/pg/schema/auth";
import { bal_txs } from "$/pg/schema/bal-tx";
import { dists } from "$/pg/schema/dist";
import {
  donation_donors,
  donation_recipients,
  donation_settlements,
  donations,
} from "$/pg/schema/donation";
import { funds } from "$/pg/schema/fund";
import { donation_match_events } from "$/pg/schema/match";
import { nav_holders, nav_log_positions, nav_logs } from "$/pg/schema/nav";
import { npos } from "$/pg/schema/npo";
import {
  type IPartnerAmount,
  type IPartnerPledge,
  partner_events,
  partner_payments,
  partner_tenants,
  partner_webhook_endpoints,
} from "$/pg/schema/partner";
import { payouts } from "$/pg/schema/payout";
import { rev_logs } from "$/pg/schema/revenue";
import type { TestDb } from "$/pg/test-utils/pglite";

// --- mocks (hoisted) ---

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

// the only faked seam: the donation row, the settlement records and the arrival
// claim all run against real postgres, because the refusal this action has to
// report is a db gate and a stubbed query could not demonstrate it.
const send_email = vi.hoisted(() =>
  vi.fn(async (_i: { node: any; to: string[]; subject: string }) => ({
    data: { id: "email-1", response: "250 ok" },
    error: null,
  }))
);
const send_email_or_throw = vi.hoisted(() =>
  vi.fn(async (_i: { node: any; to: string[]; subject: string }) => ({
    id: "email-receipt-1",
    response: "250 ok",
  }))
);
vi.mock("$/email", () => ({
  send_email,
  send_email_or_throw,
  sender: "test@test.com",
}));

const report_error = vi.hoisted(() => vi.fn());
vi.mock("@/errors/report", () => ({ report_error }));

// the other faked seam: `enqueue` is a live qstash call, and constructing its
// client at import time already needs credentials this suite has none of. what
// the route has to be shown doing is handing the msgs over at all — the queue's
// own behaviour is not under test here.
const enqueue = vi.hoisted(() => vi.fn(async (..._msgs: unknown[]) => {}));
const schedule = vi.hoisted(() => vi.fn(async (..._msgs: unknown[]) => {}));
vi.mock("$/kit/queue", () => ({ enqueue, schedule }));

// --- imports (after mocks) ---

import { handle_don_receipt } from "#/routes/api.q-handler.$event/handle-don-receipt";
import { create_test_db } from "$/pg/test-utils/pglite";
import { action, loader } from "./api";

// --- setup ---

let npo_id: number;
let other_npo_id: number;
let counter = 0;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  vi.clearAllMocks();
  enqueue.mockReset();
  enqueue.mockImplementation(async () => {});
  const db = test_db.current!.db;
  await db.delete(partner_events);
  await db.delete(partner_payments);
  await db.delete(partner_tenants);
  await db.delete(donation_match_events);
  await db.delete(payouts);
  await db.delete(bal_txs);
  await db.delete(rev_logs);
  await db.delete(dists);
  await db.delete(donation_settlements);
  await db.delete(donation_donors);
  await db.delete(donation_recipients);
  await db.delete(partner_payments);
  await db.delete(donations);
  // funds sit between the recipient rows above and the npos/user rows below
  await db.delete(funds);
  await db.delete(user);
  await db.delete(nav_holders);
  await db.delete(nav_log_positions);
  await db.delete(nav_logs);
  await db.delete(npos);
  counter = 0;

  const rows = await db
    .insert(npos)
    .values([
      {
        registration_number: "EIN-MATCH-STTL",
        name: "Freegan Food Foundation",
        endow_designation: "Charity",
        overview_pt: "[]",
        hq_country: "United States",
        allocation: { liq: 100, lock: 0, cash: 0 },
      },
      {
        registration_number: "EIN-MATCH-OTHER",
        name: "Zebra Wildlife Trust",
        endow_designation: "Charity",
        overview_pt: "[]",
        hq_country: "United States",
        allocation: { liq: 100, lock: 0, cash: 0 },
      },
    ])
    .returning({ id: npos.id });
  npo_id = rows[0]!.id;
  other_npo_id = rows[1]!.id;

  // a fund needs a creator; nothing under test reads it
  await db.insert(user).values({
    id: "u-fund-creator",
    name: "Fund Creator",
    email: "creator@test.com",
    first_name: "Fund",
    last_name: "Creator",
  });

  // a nav log without its positions is refused by a deferred check, so the pair
  // goes in together
  const now = new Date().toISOString();
  await db.transaction(async (tx) => {
    await tx.insert(nav_logs).values({
      date: now,
      reason: "test",
      units: 100,
      price: 1,
      price_updated: now,
    });
    await tx.insert(nav_log_positions).values({
      date: now,
      ticker: "CASH",
      qty: 1000,
      price: 1,
      value: 1000,
      price_date: now,
    });
  });
});

/** the donor's original gift — the one an employer is asked to match */
async function seed_gift(o?: {
  company_name?: string | null;
  email?: string;
  to_npo?: number;
  status?: "settled" | "refunded";
  stamps?: Partial<typeof donation_match_events.$inferInsert>;
}) {
  counter++;
  const db = test_db.current!.db;
  const id = `gift-${counter}`;
  const to = o?.to_npo ?? npo_id;
  await db.insert(donations).values({
    id,
    upusd: 1,
    status: o?.status ?? "settled",
    amount_base: 50,
    amount_tip: 0,
    amount_fee_allowance: 0,
    currency: "USD",
    frequency: "one-time",
    source: "bg-marketplace",
    via: "stripe:card",
  });
  await db.insert(donation_recipients).values({
    donation_id: id,
    npo_id: to,
    name: to === npo_id ? "Freegan Food Foundation" : "Zebra Wildlife Trust",
    type: "npo",
  });
  await db.insert(donation_donors).values({
    donation_id: id,
    email: o?.email ?? "donor@test.com",
    name: "Ada Lovelace",
    company_name:
      o?.company_name === null ? null : (o?.company_name ?? "Acme Inc"),
  });
  if (o?.stamps) {
    await db.insert(donation_match_events).values({
      id: `evt-${counter}`,
      donation_id: id,
      ...o.stamps,
    });
  }
  return id;
}

/**
 * the same gift, given to a fund instead of one nonprofit — employer capture is
 * offered on these too, so a match for one has to reach the fund's members.
 */
async function seed_fund_gift(members: number[]) {
  counter++;
  const db = test_db.current!.db;
  const id = `gift-${counter}`;
  const fund_id = `fund-${counter}`;
  await db.insert(funds).values({
    id: fund_id,
    name: "Rainforest Fund",
    description_pt: "[]",
    banner: "banner.jpg",
    logo: "logo.jpg",
    creator_id: "u-fund-creator",
  });
  await db.insert(donations).values({
    id,
    upusd: 1,
    status: "settled",
    amount_base: 50,
    amount_tip: 0,
    amount_fee_allowance: 0,
    currency: "USD",
    frequency: "one-time",
    source: "bg-marketplace",
    via: "stripe:card",
  });
  await db.insert(donation_recipients).values({
    donation_id: id,
    fund_id,
    name: "Rainforest Fund",
    type: "fund",
    members,
  });
  await db.insert(donation_donors).values({
    donation_id: id,
    email: "donor@test.com",
    name: "Ada Lovelace",
    company_name: "Acme Inc",
  });
  return { id, fund_id };
}

type Fields = {
  from?: string;
  npo_id?: string;
  donor_name?: string;
  donor_email?: string;
  gross?: string;
  incoming_fee?: string;
  intermediary_fee?: string;
  net?: string;
  reference?: string;
  for_donation_id?: string;
  /** the pledge the money settles; beside a cheque, `received_on` has no
   * default */
  pledge_id?: string;
  /** a stock gift's; default to 10 shares of ACME received today */
  stock_name?: string;
  stock_ticker?: string;
  stock_shares?: string;
  /** default to today for a bank or stock gift, and to no receipt for a bank
   * gift; dropped when null */
  received_on?: string | null;
  receipt_to?: string | null;
  /** the confirm's idempotency key; a fresh one per call unless named, and
   * left off the body when null, as a page loaded before the key existed posts */
  key?: string | null;
};

function settle(f: Fields) {
  const body = new URLSearchParams({
    npo_id: (f.npo_id ?? npo_id).toString(),
    ...(f.gross !== undefined ? { gross: f.gross } : {}),
    ...(f.net !== undefined || f.gross === undefined
      ? { net: f.net ?? "50" }
      : {}),
    ...(f.incoming_fee !== undefined ? { incoming_fee: f.incoming_fee } : {}),
    ...(f.intermediary_fee !== undefined
      ? { intermediary_fee: f.intermediary_fee }
      : {}),
    reference: f.reference ?? "Employer cheque #1",
    ...(f.from ? { from: f.from } : {}),
    // sent whenever the field is named, blank included — the form posts every
    // key it holds, so "" is what an untouched box actually arrives as
    ...(f.donor_name !== undefined ? { donor_name: f.donor_name } : {}),
    ...(f.donor_email !== undefined ? { donor_email: f.donor_email } : {}),
    ...(f.for_donation_id ? { for_donation_id: f.for_donation_id } : {}),
  });
  if (f.from === "ach" || f.from === "wire" || f.receipt_to) {
    const today = new Date().toISOString().slice(0, 10);
    if (f.received_on !== null) body.set("received_on", f.received_on ?? today);
    if (f.receipt_to !== null) body.set("receipt_to", f.receipt_to ?? "none");
  }
  if (f.from === "stocks") {
    body.set("stock_name", f.stock_name ?? "ACME Corporation");
    body.set("stock_ticker", f.stock_ticker ?? "ACME");
    body.set("stock_shares", f.stock_shares ?? "10");
    if (f.received_on !== null) {
      const today = new Date().toISOString().slice(0, 10);
      body.set("received_on", f.received_on ?? today);
    }
  }
  if (f.pledge_id) {
    body.set("pledge_id", f.pledge_id);
    if (f.received_on) body.set("received_on", f.received_on);
  }
  if (f.key !== null) body.set("idempotency_key", f.key ?? crypto.randomUUID());
  const url = "http://localhost/platform/donation-settlements/create";
  return action({
    ...doc_args(new Request(url, { method: "POST", body })),
    params: {},
    context: {} as any,
  } as any);
}

function preview(p: Record<string, string>) {
  const url = `http://localhost/platform/donation-settlements/create?${new URLSearchParams(p)}`;
  return loader({
    ...doc_args(new Request(url)),
    params: {},
    context: {} as any,
  } as any);
}

const events = () => test_db.current!.db.select().from(donation_match_events);
const dons = () => test_db.current!.db.select().from(donations);
const dist_rows = () => test_db.current!.db.select().from(dists);
const payout_rows = () => test_db.current!.db.select().from(payouts);
const bal_tx_rows = () => test_db.current!.db.select().from(bal_txs);
const recipient_of = async (donation_id: string) => {
  const [row] = await test_db
    .current!.db.select()
    .from(donation_recipients)
    .where(eq(donation_recipients.donation_id, donation_id));
  return row!;
};
// `donation_put` splits the payer across subtables — who paid lives here
const donor_of = async (donation_id: string) => {
  const [row] = await test_db
    .current!.db.select()
    .from(donation_donors)
    .where(eq(donation_donors.donation_id, donation_id));
  return row!;
};

describe("settlement create — an employer's match arrives", () => {
  test("records the gift, stamps the arrival, and tells the donor once", async () => {
    const gift = await seed_gift();

    const res = await settle({ from: "match", for_donation_id: gift });

    expect(res).toEqual({ ok: true });

    // the employer's money is its own donation row, keyed `match` — the string
    // `match_funnel` excludes so the funnel's denominator stays the donor gifts
    const rows = await dons();
    const match = rows.find((d) => d.id !== gift)!;
    expect(match.via).toBe("match");
    expect(match.status).toBe("settled");

    // the event hangs off the donor's gift and points at the employer's row
    const [evt] = await events();
    expect(evt!.donation_id).toBe(gift);
    expect(evt!.matched_donation_id).toBe(match.id);
    expect(evt!.matched_at).not.toBeNull();

    expect(send_email).toHaveBeenCalledTimes(1);
    expect(send_email.mock.calls[0]![0]).toMatchObject({
      to: ["donor@test.com"],
      subject: "A matching gift arrived for your donation",
    });
    const html = await render(send_email.mock.calls[0]![0].node);
    expect(html).toContain(`/donations/${gift}"`);
  });

  test("tells staff when the donor's address never came", async () => {
    const gift = await seed_gift({ email: PLACEHOLDER_EMAIL });

    await settle({ from: "match", for_donation_id: gift });

    expect(send_email.mock.calls[0]![0]).toMatchObject({
      to: ["inbox@staff.test"],
      subject: "[Test] A matching gift arrived for your donation",
    });
  });

  test("links the donor to their gift on the nonprofit's own site when it was made there", async () => {
    const gift = await seed_gift();
    const gift_url = "https://hope.better.giving/gift/tok_1";
    const db = test_db.current!.db;
    await seed_partner(db, { npo_id, donation_id: gift });
    await db.update(partner_payments).set({ gift_url });

    await settle({ from: "match", for_donation_id: gift });

    const html = await render(send_email.mock.calls[0]![0].node);
    expect(html).toContain(`href="${gift_url}"`);
    expect(html).not.toContain(`/donations/${gift}`);
  });
});

describe("settlement create — a match the gift can't take", () => {
  test("a second arrival is refused, and leaves no donation behind", async () => {
    const gift = await seed_gift({
      stamps: {
        matched_donation_id: null,
        matched_at: null,
      },
    });
    await settle({ from: "match", for_donation_id: gift });
    vi.clearAllMocks();

    const res = await settle({
      from: "match",
      for_donation_id: gift,
      reference: "Employer cheque #2",
    });

    // the admin is holding a cheque: "already recorded" and "refunded" are
    // different problems and must not arrive as the same sentence
    expect(res).toEqual({
      ok: false,
      error: `A match is already recorded for donation ${gift}`,
    });

    // the refusal is the last write in the transaction, so the employer's row
    // and the npo credit go back with it — a settlement reported as failed that
    // left money recorded is the one outcome worth rolling back for
    const rows = await dons();
    expect(rows.filter((d) => d.via === "match")).toHaveLength(1);
    expect(send_email).not.toHaveBeenCalled();
    // and the nonprofit hears nothing either: the msgs the rolled-back
    // `settle_npo` produced would announce a distribution that no longer exists
    expect(enqueue).not.toHaveBeenCalled();
  });

  test("a refunded gift is refused, and says so in its own words", async () => {
    const gift = await seed_gift({
      status: "refunded",
      stamps: { voided_at: "2026-07-08T00:00:00Z", void_reason: "refunded" },
    });

    const res = await settle({ from: "match", for_donation_id: gift });

    expect(res).toEqual({
      ok: false,
      error: `Donation ${gift} was refunded — there is nothing left to match`,
    });
    expect((await dons()).filter((d) => d.via === "match")).toHaveLength(0);
    expect(send_email).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  test("an id that resolves to nothing is refused before anything is written", async () => {
    const res = await settle({
      from: "match",
      for_donation_id: "no-such-gift",
    });

    expect(res).toEqual({
      ok: false,
      error: "Donation no-such-gift not found",
    });
    expect(await dons()).toHaveLength(0);
  });

  test("an npo that disagrees with the gift's is refused", async () => {
    const gift = await seed_gift({ to_npo: undefined });

    // an employer's match goes to the nonprofit the gift went to; a form naming
    // a different one is a mis-keyed id, not a second intent
    const res = await settle({
      from: "match",
      for_donation_id: gift,
      npo_id: other_npo_id.toString(),
    });

    expect(res).toEqual({
      ok: false,
      error: `Donation ${gift} went to Freegan Food Foundation — a match goes to the same nonprofit as the gift it matches`,
    });
    expect((await dons()).filter((d) => d.via === "match")).toHaveLength(0);
    expect(await events()).toHaveLength(0);
    expect(send_email).not.toHaveBeenCalled();
  });
});

describe("settlement create — a match for a gift that went to a fund", () => {
  test("reaches every active member, and stamps the arrival once", async () => {
    const { id: gift, fund_id } = await seed_fund_gift([npo_id, other_npo_id]);

    // no nonprofit is picked: a fund gift has none of its own, and the gift is
    // what decides where the employer's money goes
    const res = await settle({
      from: "match",
      for_donation_id: gift,
      npo_id: "",
    });

    expect(res).toEqual({ ok: true });

    const rows = await dist_rows();
    expect(rows.map((r) => r.to_id).sort()).toEqual(
      [npo_id, other_npo_id].sort()
    );

    // the 50 is *split*, not handed to each member: a fan-out that credited
    // every destination the full amount reaches the right nonprofits with twice
    // the money, and passes every id-only assertion above
    expect(rows.map((r) => r.amount)).toEqual([25, 25]);
    expect(rows.reduce((t, r) => t + r.amount!, 0)).toBe(50);
    expect(rows.reduce((t, r) => t + r.net!, 0)).toBeCloseTo(50, 6);
    // and each member's balance is credited once, not once per destination —
    // a 100% liq allocation raises one savings entry per member and no grant
    const bals = await bal_tx_rows();
    expect(bals.map((b) => b.account)).toEqual(["liq", "liq"]);
    expect(bals.reduce((t, b) => t + b.amount, 0)).toBeCloseTo(50, 6);
    expect(await payout_rows()).toHaveLength(0);

    // the employer's row is the fund donation the gift was, not a nonprofit one
    // — the fan-out is a settlement detail and does not reshape the parent
    const match = (await dons()).find((d) => d.via === "match")!;
    const recip = await recipient_of(match.id);
    expect(recip.type).toBe("fund");
    expect(recip.fund_id).toBe(fund_id);
    expect(recip.members).toEqual([npo_id, other_npo_id]);

    // one gift, one arrival, one donor told — however many members shared it
    const evts = await events();
    expect(evts).toHaveLength(1);
    expect(evts[0]!.donation_id).toBe(gift);
    expect(evts[0]!.matched_donation_id).toBe(match.id);
    expect(send_email).toHaveBeenCalledTimes(1);
  });

  test("pre-locks all destination npos in ascending id order before any nav_lock on lock-allocating fund matches", async () => {
    await test_db
      .current!.db.update(npos)
      .set({ allocation: { cash: 0, liq: 50, lock: 50 } });
    const { id: gift } = await seed_fund_gift([other_npo_id, npo_id]);

    const steps: string[] = [];
    const client = test_db.current!.client;
    const orig = client.transaction.bind(client);
    const spy = vi.spyOn(client, "transaction").mockImplementation((work) =>
      orig((tx) => {
        const query = tx.query.bind(tx);
        tx.query = ((text: string, params?: any[], options?: any) => {
          if (/order by "npos"\."id" asc for no key update/i.test(text)) {
            steps.push(`prelock_npos:${JSON.stringify(params)}`);
          } else if (/pg_advisory_xact_lock\(/.test(text)) {
            steps.push(`lock:${params?.[0]}`);
          }
          return query(text, params, options);
        }) as typeof tx.query;
        return work(tx);
      })
    );

    let res: unknown;
    try {
      res = await settle({
        from: "match",
        for_donation_id: gift,
        npo_id: "",
      });
    } finally {
      spy.mockRestore();
    }

    expect(res).toEqual({ ok: true });
    const sorted = [npo_id, other_npo_id].sort((a, b) => a - b);
    expect(steps[0]).toBe(`prelock_npos:${JSON.stringify(sorted)}`);
    expect(steps.filter((s) => s === "lock:nav_logs").length).toBeGreaterThan(
      0
    );
  });

  test("a fund with no active members is refused, and writes nothing", async () => {
    const { id: gift } = await seed_fund_gift([npo_id, other_npo_id]);
    await test_db.current!.db.update(npos).set({ active: false });

    const res = await settle({
      from: "match",
      for_donation_id: gift,
      npo_id: "",
    });

    // an employer's row recorded against no recipient is money credited to
    // nobody — refuse it rather than bank it and lose track
    expect(res).toEqual({
      ok: false,
      error: `Donation ${gift} went to Rainforest Fund, which has no active nonprofits left — there is nowhere to settle its match`,
    });
    expect(await dons()).toHaveLength(1);
    expect(await dist_rows()).toHaveLength(0);
    expect(await events()).toHaveLength(0);
    expect(send_email).not.toHaveBeenCalled();
  });

  test("a nonprofit picked beside a fund gift is refused, not dropped", async () => {
    const { id: gift } = await seed_fund_gift([npo_id, other_npo_id]);

    // symmetric with the npo case: a form that names a recipient the gift
    // disagrees with is a mis-keyed id. dropping it silently would put that
    // nonprofit's name on the success screen having sent it nothing.
    const res = await settle({
      from: "match",
      for_donation_id: gift,
      npo_id: npo_id.toString(),
    });

    expect(res).toEqual({
      ok: false,
      error: `Donation ${gift} went to Rainforest Fund — a match follows the fund the gift was given to, not a nonprofit picked beside it`,
    });
    expect((await dons()).filter((d) => d.via === "match")).toHaveLength(0);
    expect(await events()).toHaveLength(0);
    expect(send_email).not.toHaveBeenCalled();
  });
});

describe("settlement create — a match for a gift whose nonprofit went inactive", () => {
  test("is refused, not banked with the donor told it arrived", async () => {
    const gift = await seed_gift();
    await test_db
      .current!.db.update(npos)
      .set({ active: false })
      .where(eq(npos.id, npo_id));

    const res = await settle({
      from: "match",
      for_donation_id: gift,
      npo_id: "",
    });

    // `settle_npo` skips an inactive npo and writes nothing, so without a
    // destination check the employer's row lands, the stamp burns and the donor
    // is mailed that their match arrived — against no distribution at all
    expect(res).toEqual({
      ok: false,
      error: `Donation ${gift} went to Freegan Food Foundation, which is no longer active — there is nowhere to settle its match`,
    });
    expect((await dons()).filter((d) => d.via === "match")).toHaveLength(0);
    expect(await dist_rows()).toHaveLength(0);
    expect(await events()).toHaveLength(0);
    expect(send_email).not.toHaveBeenCalled();
  });

  test("previews no records for it either", async () => {
    const gift = await seed_gift();
    await test_db
      .current!.db.update(npos)
      .set({ active: false })
      .where(eq(npos.id, npo_id));

    const res = await preview({ net: "50", for_donation_id: gift });

    // showing a full set of records for a settlement that will be refused is
    // the same lie one step earlier
    expect(res).toEqual({
      preview: null,
      previews: [],
      error: `Donation ${gift} went to Freegan Food Foundation, which is no longer active — there is nowhere to settle its match`,
    });
  });
});

describe("settlement create — a nonprofit picked in the form that went inactive", () => {
  const deactivate = () =>
    test_db
      .current!.db.update(npos)
      .set({ active: false })
      .where(eq(npos.id, npo_id));

  test("is refused rather than recorded against nobody", async () => {
    await deactivate();

    const res = await settle({ from: "cheque" });

    // the selector only ever offers active nonprofits, so this one deactivated
    // while the form was open. `settle_npo` skips the write, so without this
    // check the cheque is banked, no distribution exists behind it and the
    // admin is told it worked
    expect(res).toEqual({
      ok: false,
      error:
        "Freegan Food Foundation is no longer active — there is nowhere to settle this",
    });
    expect(await dons()).toHaveLength(0);
    expect(await dist_rows()).toHaveLength(0);
  });

  test("previews no records for it either", async () => {
    await deactivate();

    const res = await preview({ net: "50", npo_id: npo_id.toString() });

    expect(res).toEqual({
      preview: null,
      previews: [],
      error:
        "Freegan Food Foundation is no longer active — there is nowhere to settle this",
    });
  });

  test("an active nonprofit is unaffected", async () => {
    const res = await settle({ from: "cheque" });

    expect(res).toEqual({ ok: true });
    expect(await dist_rows()).toHaveLength(1);
  });
});

describe("settlement preview — a load that resolves to nothing says why", () => {
  test("an id that resolves to no gift", async () => {
    const res = await preview({ net: "50", for_donation_id: "no-such-gift" });

    // the preview step is where an admin finds out they mis-keyed the id, and
    // a completed load with no records and no sentence is a dead end
    expect(res).toEqual({
      preview: null,
      previews: [],
      error: "Donation no-such-gift not found",
    });
  });

  test("a fund whose members have all gone inactive", async () => {
    const { id: gift } = await seed_fund_gift([npo_id, other_npo_id]);
    await test_db.current!.db.update(npos).set({ active: false });

    const res = await preview({ net: "50", for_donation_id: gift });

    // word for word what the action refuses with — the two steps must not
    // disagree about why the same settlement can't happen
    expect(res).toEqual({
      preview: null,
      previews: [],
      error: `Donation ${gift} went to Rainforest Fund, which has no active nonprofits left — there is nowhere to settle its match`,
    });
  });

  test("a nonprofit id that resolves to nothing", async () => {
    const res = await preview({ net: "50", npo_id: "999999" });

    expect(res).toEqual({
      preview: null,
      previews: [],
      error: "NPO not found",
    });
  });

  test("an untouched form stays silent", async () => {
    const res = await preview({ net: "", npo_id: "" });

    // nothing was asked for, so there is nothing to complain about
    expect(res).toMatchObject({ preview: null, previews: [], error: null });
  });

  test("a fund gift previews one destination per active member", async () => {
    const { id: gift } = await seed_fund_gift([npo_id, other_npo_id]);

    const res = await preview({ net: "50", for_donation_id: gift });

    expect(res.error).toBeNull();
    expect(res.previews.map((p) => p.npo_name).sort()).toEqual([
      "Freegan Food Foundation",
      "Zebra Wildlife Trust",
    ]);
    // the field every bundle before this one reads still carries a preview
    expect(res.preview).toBe(res.previews[0]);
  });
});

/** every msg handed to the queue across the whole action, kind-filtered */
const enqueued = (id: string) =>
  enqueue.mock.calls.flat().filter((m): m is { id: string; payload: any } => {
    return !!m && typeof m === "object" && (m as { id?: string }).id === id;
  });

describe("settlement create — the nonprofit is told about the money", () => {
  test("a match enqueues a don-dist naming the gift's nonprofit", async () => {
    const gift = await seed_gift();

    const res = await settle({ from: "match", for_donation_id: gift });

    expect(res).toEqual({ ok: true });

    // `don-dist` is what mails the nonprofit, moves country metrics and fires
    // webhooks — a settled npo whose msgs were dropped is a recipient that
    // never hears about money already sitting in its balance
    const msgs = enqueued("don-dist");
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.payload.to_id).toBe(npo_id);
    expect(msgs[0]!.payload.net).toBeCloseTo(50, 6);
  });

  test("a fund match enqueues one don-dist per active member", async () => {
    const { id: gift } = await seed_fund_gift([npo_id, other_npo_id]);

    const res = await settle({
      from: "match",
      for_donation_id: gift,
      npo_id: "",
    });

    expect(res).toEqual({ ok: true });

    // one msg per settled destination — collecting only the last loop's msgs
    // would leave every member but one unnotified
    const msgs = enqueued("don-dist");
    expect(msgs.map((m) => m.payload.to_id).sort()).toEqual(
      [npo_id, other_npo_id].sort()
    );
    expect(msgs.map((m) => m.payload.net)).toEqual([25, 25]);
  });

  test.each(["cheque", "daf"] as const)(
    "%s enqueues too — the notification is not a match feature",
    async (from) => {
      const res = await settle({ from, net: "250" });

      expect(res).toEqual({ ok: true });

      const msgs = enqueued("don-dist");
      expect(msgs).toHaveLength(1);
      expect(msgs[0]!.payload.to_id).toBe(npo_id);
      expect(msgs[0]!.payload.net).toBeCloseTo(250, 6);
    }
  );

  test("a queue that refuses does not fail a settlement already committed", async () => {
    enqueue.mockRejectedValueOnce(new Error("qstash down"));
    const gift = await seed_gift();

    const res = await settle({ from: "match", for_donation_id: gift });

    // the money is written and the stamp is burned; there is no retry on this
    // rail, so an error here would send the admin to re-key a recorded payment
    expect(res).toEqual({ ok: true });
    expect((await dons()).filter((d) => d.via === "match")).toHaveLength(1);
    expect(await dist_rows()).toHaveLength(1);
  });
});

describe("settlement create — no nonprofit named", () => {
  test("a cheque with no nonprofit says which box is empty", async () => {
    const res = await settle({ from: "cheque", npo_id: "" });

    expect(res).toEqual({ ok: false, error: "Select a nonprofit" });
    expect(await dons()).toHaveLength(0);
  });

  test("an npo gift's match needs no nonprofit picked", async () => {
    const gift = await seed_gift();

    const res = await settle({
      from: "match",
      for_donation_id: gift,
      npo_id: "",
    });

    expect(res).toEqual({ ok: true });
    expect((await dist_rows()).map((r) => r.to_id)).toEqual([npo_id]);
  });
});

describe("settlement create — what the employer's row carries", () => {
  test("the employer name the donor typed, and the settlement placeholder", async () => {
    const gift = await seed_gift({ company_name: "Globex" });

    await settle({ from: "match", for_donation_id: gift });

    const match = (await dons()).find((d) => d.via === "match")!;
    const payer = await donor_of(match.id);
    expect(payer.name).toBe("Globex");
    // the employer is not a donor — no address is held for them, so the row
    // keeps the settlement placeholder rather than borrowing the donor's
    expect(payer.email).toBe("settlement@better.giving");

    // and the donor is told, with their own employer echoed back
    const data = send_email.mock.calls[0]![0].node.props;
    expect(data.employer_name).toBe("Globex");
    expect(data.to_name).toBe("Freegan Food Foundation");
    expect(data.donation_id).toBe(gift);
    expect(data.amount.value).toBe(50);
  });

  test("falls back to the admin's reference when no employer was named", async () => {
    const gift = await seed_gift({ company_name: null });

    await settle({
      from: "match",
      for_donation_id: gift,
      reference: "Benevity disbursement #77",
    });

    const match = (await dons()).find((d) => d.via === "match")!;
    expect((await donor_of(match.id)).name).toBe("Benevity disbursement #77");
    // an internal reference is not something to show a donor as their employer
    expect(
      send_email.mock.calls[0]![0].node.props.employer_name
    ).toBeUndefined();
  });
});

describe("settlement create — an unattributable match", () => {
  test("is recorded as `match` with nothing attached, and mails no one", async () => {
    const res = await settle({
      from: "match",
      donor_name: "Northwind Traders",
      reference: "Cheque #9, no donation quoted",
    });

    expect(res).toEqual({ ok: true });

    // an employer's cheque that names no donation is still money that arrived,
    // and it is still not a gift anyone was asked to match — so it stays out of
    // the funnel's denominator by carrying the same `via`
    const rows = await dons();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.via).toBe("match");
    expect((await donor_of(rows[0]!.id)).name).toBe("Northwind Traders");

    // nothing to stamp and no donor to tell: there is no donation to attach to
    expect(await events()).toHaveLength(0);
    expect(send_email).not.toHaveBeenCalled();
  });

  test.each(["cheque", "daf", "stocks"] as const)(
    "an id typed against a %s is inert",
    async (from) => {
      const gift = await seed_gift();

      const res = await settle({ from, for_donation_id: gift });

      // recorded on its own rail, not refused and not attached to the gift
      expect(res).toEqual({ ok: true });
      expect((await dons()).filter((d) => d.via === from)).toHaveLength(1);
      expect(await events()).toHaveLength(0);
      expect(send_email).not.toHaveBeenCalled();
    }
  );
});

describe("settlement create — the paths that came before", () => {
  test.each(["cheque", "daf", "stocks"] as const)(
    "%s still records the donor's own details and sends nothing",
    async (from) => {
      const res = await settle({
        from,
        donor_name: "Doug Mendenhall",
        reference: "Fidelity deposit #789",
        net: "250",
      });

      expect(res).toEqual({ ok: true });
      const [row] = await dons();
      expect(row!.via).toBe(from);
      expect((await donor_of(row!.id)).name).toBe("Doug Mendenhall");
      expect(row!.via_extra).toBe("Fidelity deposit #789");
      expect(row!.amount_base).toBe(250);
      expect(await events()).toHaveLength(0);
      expect(send_email).not.toHaveBeenCalled();
    }
  );

  test("an omitted donor name still lands as Anonymous", async () => {
    await settle({ from: "cheque" });

    const [row] = await dons();
    expect((await donor_of(row!.id)).name).toBe("Anonymous");
  });

  test("a blank donor name lands as Anonymous too", async () => {
    // the form promises blank is fine — it places `Anonymous` in the box and
    // never marks it required — and posts "" rather than dropping the key
    const res = await settle({ from: "cheque", donor_name: "  " });

    expect(res).toEqual({ ok: true });
    const [row] = await dons();
    expect((await donor_of(row!.id)).name).toBe("Anonymous");
  });

  test("a blank donor email lands as the settlement placeholder", async () => {
    const res = await settle({ from: "cheque", donor_email: "" });

    expect(res).toEqual({ ok: true });
    const [row] = await dons();
    expect((await donor_of(row!.id)).email).toBe("settlement@better.giving");
  });

  test("a malformed donor email is refused, and named", async () => {
    // the control hands the browser no rule of its own, so this schema is the
    // only thing between a typo and a donor record nobody can write back to
    const res = await settle({ from: "cheque", donor_email: "not-an-address" });

    expect(res.ok).toBe(false);
    expect((res as { error: string }).error).toMatch(/^donor_email: /);
  });

  test("a field the schema refuses is named in the refusal", async () => {
    // an admin holding a cheque needs to know which box was rejected, not that
    // something somewhere in the form was
    const res = await settle({ from: "cheque", net: "0" });

    expect(res.ok).toBe(false);
    expect((res as { error: string }).error).toMatch(/^net: /);
  });
});

describe("settlement create — a confirm sent twice", () => {
  const sttl_rows = () =>
    test_db.current!.db.select().from(donation_settlements);

  test.each([
    ["cheque", {}],
    ["daf", {}],
    ["stocks", {}],
    ["match", { for_donation_id: "" }],
  ] as const)(
    "a %s replayed under the same key settles once, and reports the success it already had",
    async (from, extra) => {
      const key = crypto.randomUUID();
      const first = await settle({ from, key, ...extra });
      expect(first).toEqual({ ok: true });
      const bal_after_first = await bal_tx_rows();
      vi.clearAllMocks();

      const replay = await settle({ from, key, ...extra });

      // ok, not a refusal: the money committed, and an admin told otherwise
      // goes back and previews again — under a new key, settling it twice
      expect(replay).toEqual({ ok: true, replayed: true });
      expect(await dons()).toHaveLength(1);
      expect(await sttl_rows()).toHaveLength(1);
      expect(await bal_tx_rows()).toEqual(bal_after_first);
      expect(enqueue).not.toHaveBeenCalled();
      expect(send_email).not.toHaveBeenCalled();
    }
  );

  test("a matched gift replayed under the same key mails the donor once", async () => {
    const gift = await seed_gift();
    const key = crypto.randomUUID();
    expect(await settle({ from: "match", for_donation_id: gift, key })).toEqual(
      { ok: true }
    );
    vi.clearAllMocks();

    const replay = await settle({ from: "match", for_donation_id: gift, key });

    expect(replay).toEqual({ ok: true, replayed: true });
    expect(send_email).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
    expect(await sttl_rows()).toHaveLength(1);
  });

  test("two different keys are two settlements", async () => {
    expect(await settle({ key: crypto.randomUUID() })).toEqual({ ok: true });
    expect(await settle({ key: crypto.randomUUID() })).toEqual({ ok: true });

    expect(await dons()).toHaveLength(2);
    expect(await sttl_rows()).toHaveLength(2);
  });

  test("a key that is not a uuid is refused, and named", async () => {
    const res = await settle({ key: "not-a-uuid" });

    expect(res.ok).toBe(false);
    expect(!res.ok && res.error).toMatch(/^idempotency_key: /);
    expect(await dons()).toHaveLength(0);
  });

  test("a page from before the key existed is told to reload, and writes nothing", async () => {
    const res = await settle({ key: null });

    expect(res).toEqual({
      ok: false,
      error: "This page is out of date. Reload it and confirm again.",
    });
    expect(await dons()).toHaveLength(0);
  });
});

describe("settlement create — fees on a manual settlement", () => {
  test("a wire previews and credits the same amount while preserving the full gift", async () => {
    await test_db
      .current!.db.update(npos)
      .set({ fiscal_sponsored: true, hide_bg_tip: true })
      .where(eq(npos.id, npo_id));
    const input = {
      from: "wire",
      npo_id: String(npo_id),
      gross: "1000",
      incoming_fee: "3.99",
      intermediary_fee: "0.26",
      net: "995.75",
      reference: "TRANSFER-401",
    };
    const res = await preview(input);
    expect(res.preview?.txs[0]).toMatchObject({
      net: 951.75,
      fees: { processing: 4.25, base: 15, fsa: 29 },
    });
    expect(await dons()).toHaveLength(0);
    const key = crypto.randomUUID();
    expect(await settle({ ...input, key })).toEqual({ ok: true });
    expect(await settle({ ...input, key })).toEqual({
      ok: true,
      replayed: true,
    });
    expect(await dons()).toMatchObject([{ via: "wire", amount_base: 1000 }]);
    expect(
      await test_db.current!.db.select().from(donation_settlements)
    ).toMatchObject([
      { net: 995.75, fee: 4.25, fee_parts: { wise: 3.99, intermediary: 0.26 } },
    ]);
    expect((await npo_donations(npo_id)).items).toMatchObject([
      {
        via: "wire",
        amount: 1000,
        net: 951.75,
        fee_processing: 4.25,
        fee_base: 15,
        fee_fsa: 29,
        sttl_id: expect.stringMatching(/^bank-[a-f0-9]{64}$/),
      },
    ]);
    expect(await bal_tx_rows()).toMatchObject([{ amount: 951.75 }]);
    expect(enqueued("don-dist")).toMatchObject([
      { payload: { to_id: npo_id, amount: 1000, net: 951.75 } },
    ]);
  });

  test.each([
    ["ach", "0", "123.45", 123.45],
    ["wire", "6.11", "117.34", 117.34],
  ] as const)(
    "%s creates a pending grant under the correct method for the cash allocation",
    async (from, incoming_fee, net, credit) => {
      await test_db
        .current!.db.update(npos)
        .set({ allocation: { liq: 0, lock: 0, cash: 100 } })
        .where(eq(npos.id, npo_id));
      const input = {
        from,
        npo_id: String(npo_id),
        gross: "123.45",
        incoming_fee,
        net,
        reference: "TRANSFER-402",
        donor_email: "finance@example.org",
        donor_name: "Example Foundation",
      };
      const res = await preview(input);
      expect(res.preview?.txs).toContainEqual(
        expect.objectContaining({ _record: "payout", amount: credit })
      );
      expect(await settle(input)).toEqual({ ok: true });
      expect(await dons()).toMatchObject([{ via: from, amount_base: 123.45 }]);
      const gifts = await user_donations_page(input.donor_email);
      const listed = await list_donations(
        db,
        npo_id,
        new URL("http://localhost/connector/v1/donations")
      );
      expect(await listed.json()).toMatchObject({
        data: [
          {
            method: from,
            amount_minor: 12345,
            donor_name: "Example Foundation",
          },
        ],
      });
      expect(gifts.items.map(to_row)).toMatchObject([
        {
          via_id: from,
          amount: 123.45,
          status: "settled",
          via_extra: undefined,
        },
      ]);
      expect(await payout_rows()).toMatchObject([
        { type: "pending", amount: credit },
      ]);
      expect((await held_money(db, npo_id)).by_rail).toEqual([
        { rail: from, amount: credit },
      ]);
      expect(await bal_tx_rows()).toHaveLength(0);
      expect(enqueued("don-dist")).toMatchObject([
        { payload: { to_id: npo_id, net: credit } },
      ]);
    }
  );

  test.each(["", "93.88", "87.78", "93.891", "100"])(
    "the posted deposit '%s' must equal the gift less fees exactly once",
    async (net) => {
      const input = {
        from: "wire",
        npo_id: String(npo_id),
        gross: "100.00",
        incoming_fee: "6.11",
        net,
      };
      const res = await preview(input);
      expect(res.preview).toBeNull();
      expect(res.error).toMatch(/deposit/i);
      expect(await settle(input)).toEqual({ ok: false, error: res.error });
      expect(await dons()).toHaveLength(0);
      expect(enqueue).not.toHaveBeenCalled();
    }
  );

  test("a posted credit can only settle once across new forms and methods", async () => {
    const input = {
      from: "wire",
      gross: "100",
      incoming_fee: "6.11",
      net: "93.89",
      reference: "TRANSFER-403",
    };
    expect(await settle({ ...input, reference: "  " })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/reference/i),
    });
    expect(await settle(input)).toEqual({ ok: true });
    enqueue.mockClear();
    expect(
      await settle({
        ...input,
        from: "ach",
        reference: " transfer-403 ",
        npo_id: String(other_npo_id),
        receipt_to: "donor",
        donor_name: "Example Foundation",
        donor_email: "finance@example.org",
      })
    ).toMatchObject({
      ok: false,
      error: expect.stringMatching(/already recorded/i),
    });
    expect(await dons()).toHaveLength(1);
    expect(await bal_tx_rows()).toMatchObject([{ amount: 93.89 }]);
    expect(enqueue).not.toHaveBeenCalled();
    expect(
      await settle({
        from: "ach",
        gross: "100",
        net: "100",
        incoming_fee: "0",
        reference: "TRANSFER-404",
      })
    ).toEqual({ ok: true });
    const result = await history(
      doc_args(
        new Request("http://localhost/platform/donation-settlements")
      ) as Parameters<typeof history>[0]
    );
    expect(
      result.settlements.map((row) => [
        via_name(row.via),
        row.reference,
        row.net,
      ])
    ).toEqual(
      expect.arrayContaining([
        ["Wire transfer", "TRANSFER-403", 93.89],
        ["ACH", "TRANSFER-404", 100],
      ])
    );
  });

  test.each(["", "-1", "1.001", "100", "99"])(
    "a wire fee of '%s' cannot settle an invalid or depleted gift",
    async (incoming_fee) => {
      await test_db
        .current!.db.update(npos)
        .set({ fiscal_sponsored: true })
        .where(eq(npos.id, npo_id));
      const input = {
        from: "wire",
        npo_id: String(npo_id),
        gross: "100",
        incoming_fee,
        net: "1",
      };
      const res = await preview(input);
      expect(res.preview).toBeNull();
      expect(res.error).toMatch(/fee/i);
      expect(await settle(input)).toEqual({ ok: false, error: res.error });
      expect(await dons()).toHaveLength(0);
      expect(enqueue).not.toHaveBeenCalled();
    }
  );

  const bank_gift = {
    from: "wire",
    gross: "1000",
    incoming_fee: "3.99",
    intermediary_fee: "0.26",
    net: "995.75",
    donor_name: "Example Foundation",
    donor_email: "finance@example.org",
  };

  test("a direct donor's receipt covers the full gift, dated the day the bank received it", async () => {
    const started = new Date().toISOString();
    expect(
      await settle({
        ...bank_gift,
        received_on: "2026-11-30",
        receipt_to: "donor",
      })
    ).toEqual({ ok: true });

    const [don] = await dons();
    expect(don!.created_at).toMatch(/^2026-11-30/);
    // the money is booked the day it was settled, not back in a closed month
    const [sttl] = await test_db
      .current!.db.select()
      .from(donation_settlements);
    expect(+new Date(sttl!.date)).toBeGreaterThanOrEqual(+new Date(started));

    const [receipt, ...rest] = enqueued("don-sttl-receipt");
    expect(rest).toEqual([]);
    expect(receipt).toMatchObject({
      payload: {
        id: don!.id,
        via: "wire",
        created_at: expect.stringMatching(/^2026-11-30T/),
        amount: { base: 1000, tip: 0, fee_allowance: 0 },
        from_name: "Example Foundation",
        from_email: "finance@example.org",
      },
    });
  });

  test("a gift not confirmed as the donor's own sends the nonprofit's notice and no receipt", async () => {
    expect(await settle({ ...bank_gift, receipt_to: "none" })).toEqual({
      ok: true,
    });
    expect(enqueued("don-sttl-receipt")).toEqual([]);
    expect(enqueued("don-dist")).toHaveLength(1);
  });

  test("a replayed confirm queues no second receipt", async () => {
    const input = {
      ...bank_gift,
      receipt_to: "donor",
      key: crypto.randomUUID(),
    };
    await settle(input);
    expect(await settle(input)).toEqual({ ok: true, replayed: true });
    expect(enqueued("don-sttl-receipt")).toHaveLength(1);
  });

  test("a cheque ignores the receipt choice and books net rather than gross", async () => {
    const res = await settle({
      ...bank_gift,
      from: "cheque",
      receipt_to: "donor",
    });
    expect(res).toEqual({ ok: true });
    expect(enqueued("don-sttl-receipt")).toEqual([]);
    const [don] = await dons();
    expect(don!.amount_base).toBe(995.75);
  });

  test.each([
    ["no receipt choice", { receipt_to: null }, /tax receipt/i],
    ["no donor name", { receipt_to: "donor", donor_name: "" }, /donor's name/i],
    [
      "Anonymous donor name",
      { receipt_to: "donor", donor_name: "anonymous" },
      /donor's name/i,
    ],
    ["no donor email", { receipt_to: "donor", donor_email: "" }, /email/i],
    [
      "house email in mixed case",
      { receipt_to: "donor", donor_email: "Settlement@Better.Giving" },
      /email/i,
    ],
    [
      "malformed donor email",
      { receipt_to: "donor", donor_email: "not-an-address" },
      /email/i,
    ],
    ["no received date", { received_on: null }, /date/i],
    ["a future date", { received_on: "2999-01-01" }, /later than today/i],
    ["an impossible date", { received_on: "2026-02-30" }, /date/i],
    ["negative intermediary fee", { intermediary_fee: "-1" }, /intermediary/i],
    [
      "sub-cent intermediary fee",
      { intermediary_fee: "1.001" },
      /intermediary/i,
    ],
  ])("a bank gift with %s records nothing", async (_, fields, error) => {
    expect(await settle({ ...bank_gift, ...fields })).toEqual({
      ok: false,
      error: expect.stringMatching(error),
    });
    expect(await dons()).toHaveLength(0);
    expect(enqueue).not.toHaveBeenCalled();
  });

  test("fees that leave no credit for the nonprofit are rejected in both preview and settle", async () => {
    await test_db
      .current!.db.update(npos)
      .set({ fiscal_sponsored: true, hide_bg_tip: true })
      .where(eq(npos.id, npo_id));
    // $100 gross less $96 incoming = $4 net, while base (1.5%) + fsa (2.9%) = $4.40 > $4
    const input = {
      ...bank_gift,
      npo_id: String(npo_id),
      gross: "100",
      incoming_fee: "96",
      intermediary_fee: "0",
      net: "4",
      receipt_to: "none",
    };
    const prev = await preview(input);
    expect(prev.preview).toBeNull();
    expect(prev.error).toMatch(/leave nothing to credit/i);
    expect(await settle(input)).toEqual({ ok: false, error: prev.error });
    expect(await dons()).toHaveLength(0);
    expect(enqueue).not.toHaveBeenCalled();
  });

  test("a bank gift needs a gross amount even if the old net field is present", async () => {
    const res = await settle({ from: "ach", net: "100", incoming_fee: "0" });
    expect(res).toEqual({ ok: false, error: "Enter the gross gift." });
    expect(await dons()).toHaveLength(0);
  });

  test("a fiscally sponsored nonprofit's cheque is charged on the net it settled", async () => {
    await test_db
      .current!.db.update(npos)
      .set({ fiscal_sponsored: true, hide_bg_tip: true })
      .where(eq(npos.id, npo_id));

    const res = await settle({ from: "cheque", net: "97.50" });

    expect(res).toEqual({ ok: true });
    const [dist] = await dist_rows();
    expect(dist!.fee_processing).toBe(0);
    expect(dist!.fee_fsa).toBeCloseTo(97.5 * 0.029, 10);
    expect(dist!.fee_base).toBeCloseTo(97.5 * 0.015, 10);
    expect(dist!.net).toBeCloseTo(97.5 * (1 - 0.029 - 0.015), 10);
  });

  test("when receipt enqueue fails, falls back to direct receipt delivery and stamps receipt_sent_at", async () => {
    enqueue.mockImplementation(async (...msgs: any[]) => {
      if (msgs.some((m) => m.id === "don-sttl-receipt")) {
        throw new Error("queue down");
      }
    });

    const res = await settle({ ...bank_gift, receipt_to: "donor" });

    expect(res).toEqual({ ok: true });
    expect(enqueued("don-dist")).toHaveLength(1);
    expect(send_email_or_throw).toHaveBeenCalledTimes(1);
    expect(send_email_or_throw.mock.calls[0]![0].to).toEqual([
      "finance@example.org",
    ]);
    const [don] = await dons();
    expect(don!.receipt_sent_at).not.toBeNull();
    expect(report_error).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        donation_id: don!.id,
        send_receipt: true,
        during: "settlement receipt enqueue",
      })
    );
  });

  test("a don-dist enqueue failure does not skip enqueueing the donor receipt", async () => {
    enqueue.mockImplementation(async (...msgs: any[]) => {
      if (msgs.some((m) => m.id === "don-dist")) {
        throw new Error("dist queue blip");
      }
    });

    const res = await settle({ ...bank_gift, receipt_to: "donor" });

    expect(res).toEqual({ ok: true });
    expect(enqueued("don-sttl-receipt")).toHaveLength(1);
    expect(send_email_or_throw).not.toHaveBeenCalled();
    expect(report_error).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ during: "settlement dist enqueue" })
    );
  });

  test("when both receipt enqueue and direct fallback fail, releases the lease, reports the donation id, and surfaces recovery info", async () => {
    enqueue.mockImplementation(async (...msgs: any[]) => {
      if (msgs.some((m) => m.id === "don-sttl-receipt")) {
        throw new Error("queue down");
      }
    });
    send_email_or_throw.mockRejectedValueOnce(new Error("smtp down"));

    const res = await settle({ ...bank_gift, receipt_to: "donor" });

    const [don] = await dons();
    expect(res).toEqual({ ok: true, receipt_unsent_id: don!.id });
    expect(enqueued("don-dist")).toHaveLength(1);
    expect(don!.receipt_sent_at).toBeNull();
    expect(don!.receipt_claimed_at).toBeNull();
    expect(report_error).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        donation_id: don!.id,
        send_receipt: true,
        during: "settlement receipt enqueue",
      })
    );
    expect(report_error).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        donation_id: don!.id,
        send_receipt: true,
        during: "settlement receipt fallback",
      })
    );
  });
});

describe("settlement create — the shares of a stock gift", () => {
  test("are kept with the day they arrived, for the donor's receipt", async () => {
    const res = await settle({
      from: "stocks",
      stock_name: " Acme Corp ",
      stock_ticker: " acme ",
      stock_shares: "10.123456",
      received_on: "2026-11-30",
    });

    expect(res).toEqual({ ok: true });
    const [row] = await dons();
    expect(await donation_get(row!.id)).toMatchObject({
      created_at: expect.stringMatching(/^2026-11-30/),
      stock: { name: "Acme Corp", ticker: "ACME", shares: 10.123456 },
    });
    // the nonprofit's share keeps the day it was recorded, as its balance does
    expect(enqueued("don-dist")[0]!.payload.date_created).not.toMatch(
      /^2026-11-30/
    );
  });

  test("the gift is on the donor's list when staff typed the email in capitals", async () => {
    await settle({
      from: "stocks",
      donor_email: "Donor@Example.org",
      received_on: "2026-11-30",
    });

    const { items } = await user_donations_page("donor@example.org");
    expect(items).toMatchObject([{ via: "stocks" }]);
  });

  test.each([
    ["no company", { stock_name: " " }, /company/],
    ["no ticker", { stock_ticker: " " }, /ticker/i],
    ["a ticker with a space in it", { stock_ticker: "AC ME" }, /ticker/i],
    ["no shares", { stock_shares: "" }, /shares/i],
    ["zero shares", { stock_shares: "0.0" }, /shares/i],
    ["no received date", { received_on: null }, /date/],
  ])("%s is refused, and writes nothing", async (_, fields, error) => {
    expect(await settle({ from: "stocks", ...fields })).toEqual({
      ok: false,
      error: expect.stringMatching(error),
    });
    expect(await dons()).toEqual([]);
  });
});

describe("settlement create — a pledge arrives", () => {
  const NO_PARTS: IPartnerAmount = {
    gift: 0,
    gift_fee_cover: 0,
    contribution: 0,
    contribution_fee_cover: 0,
  };
  const PLEDGES = {
    stock: {
      via: "stocks",
      amount: NO_PARTS,
      pledge: {
        method: "stock",
        reference: "Freegan",
        ticker: "ACME",
        shares: "10",
        contribution_shares: "1",
      } satisfies IPartnerPledge,
    },
    ira_qcd: {
      via: "ira_qcd",
      amount: { ...NO_PARTS, gift: 90_000, contribution: 10_000 },
      pledge: {
        method: "ira_qcd",
        reference: "Freegan",
        amount_minor: 100_000,
      } satisfies IPartnerPledge,
    },
    check: {
      via: "cheque",
      amount: { ...NO_PARTS, gift: 90_000, contribution: 10_000 },
      pledge: {
        method: "check",
        reference: "Freegan",
        amount_minor: 100_000,
      } satisfies IPartnerPledge,
    },
  };

  /** a pledge made on the nonprofit's own site: nine parts gift, one part
   * contribution */
  async function seed_pledge(
    method: keyof typeof PLEDGES,
    amount: IPartnerAmount = PLEDGES[method].amount
  ) {
    const { via, pledge } = PLEDGES[method];
    const db = test_db.current!.db;
    const id = `pledge-${method}`;
    await db.insert(donations).values({
      id,
      upusd: 1,
      status: "intent",
      amount_base: amount.gift / 100,
      amount_tip: amount.contribution / 100,
      amount_fee_allowance: 0,
      currency: "USD",
      frequency: "one-time",
      source: "partner-api",
      via,
      via_extra: "Freegan",
    });
    await db.insert(donation_recipients).values({
      donation_id: id,
      npo_id,
      name: "Freegan Food Foundation",
      type: "npo",
    });
    await db.insert(donation_donors).values({
      donation_id: id,
      email: "donor@test.com",
      name: "Ada Lovelace",
    });
    await db.insert(partner_tenants).values({ npo_id, event_secret: "sealed" });
    await db.insert(partner_webhook_endpoints).values({
      npo_id,
      url: "https://giving.example.org/hook",
      event_types: ["payment.settled", "payment.updated"],
      state: "enabled",
      secret_sealed: "sealed",
    });
    await db.insert(partner_payments).values({
      npo_id,
      gift_id: `gift-${method}`,
      fingerprint: "f",
      method,
      currency: "USD",
      amount,
      contribution_row: true,
      attribution: {
        contribution_offered: true,
        deployment_origin: "https://giving.example.org",
        form: { id: "form-1", name: "Give" },
      },
      donation_id: id,
      response: { id, client: { provider: "pledge", token: id }, pledge },
    });
    return id;
  }

  /** the gifts the settlements page shows */
  const listed = async () => {
    const { settlements } = await history(
      doc_args(
        new Request("http://localhost/platform/donation-settlements")
      ) as Parameters<typeof history>[0]
    );
    return settlements.map((s) => s.donation_id);
  };

  const site_events = () =>
    test_db
      .current!.db.select({
        type: partner_events.type,
        data: partner_events.data,
      })
      .from(partner_events)
      .orderBy(partner_events.seq);

  test.each([
    ["stock", "stocks", "1234.50", { gift: 111_105, contribution: 12_345 }],
    ["ira_qcd", "cheque", "800", { gift: 72_000, contribution: 8_000 }],
    ["check", "cheque", "800", { gift: 72_000, contribution: 8_000 }],
  ] as const)(
    "a %s pledge settles by %s for the %s that came in, split as pledged: the site is told and the receipts are queued once",
    async (method, from, net, parts) => {
      const pledge_id = await seed_pledge(method);
      const input = {
        from,
        // left unpicked, as the form allows for a pledge
        npo_id: "",
        pledge_id,
        net,
        received_on: "2026-11-30",
        reference: "Arrived #1",
        key: crypto.randomUUID(),
      };

      expect(await listed()).toEqual([]);

      expect(await settle(input)).toEqual({ ok: true });
      expect(await settle(input)).toEqual({ ok: true, replayed: true });

      expect(await listed()).toEqual([pledge_id]);

      const [don, ...others] = await dons();
      expect(others).toEqual([]);
      expect(don).toMatchObject({
        id: pledge_id,
        status: "settled",
        via: PLEDGES[method].via,
        via_extra: "Arrived #1",
        created_at: expect.stringMatching(/^2026-11-30/),
        amount_base: parts.gift / 100,
        amount_tip: parts.contribution / 100,
      });
      // the nonprofit is credited its part, and the contribution is revenue
      expect(await dist_rows()).toMatchObject([
        { to_id: npo_id, net: parts.gift / 100 },
      ]);
      expect(await test_db.current!.db.select().from(rev_logs)).toMatchObject([
        { type: "tip", gross: parts.contribution / 100 },
      ]);

      const amount = { ...NO_PARTS, ...parts };
      const told = await site_events();
      expect(told.map((e) => e.type)).toEqual([
        "payment.settled",
        "payment.updated",
      ]);
      expect(told[0]!.data).toMatchObject({
        id: pledge_id,
        amount,
        occurred_at: expect.stringMatching(/^2026-11-30/),
      });
      expect(schedule).toHaveBeenCalled();

      expect(enqueued("don-sttl-receipt")).toMatchObject([
        {
          payload: {
            id: pledge_id,
            created_at: expect.stringMatching(/^2026-11-30/),
            amount: {
              base: parts.gift / 100,
              tip: parts.contribution / 100,
              fee_allowance: 0,
            },
            from_email: "donor@test.com",
          },
        },
      ]);
    }
  );

  test("a check with no contribution goes to the nonprofit whole, and has one receipt", async () => {
    const pledge_id = await seed_pledge("check", {
      ...NO_PARTS,
      gift: 100_000,
    });
    await settle({
      from: "cheque",
      pledge_id,
      net: "1000",
      received_on: "2026-11-30",
    });

    await handle_don_receipt(enqueued("don-sttl-receipt")[0]!.payload);

    expect(await dist_rows()).toMatchObject([{ to_id: npo_id, net: 1000 }]);
    expect(await test_db.current!.db.select().from(rev_logs)).toEqual([]);
    expect(send_email_or_throw).toHaveBeenCalledTimes(1);
    const { to, node } = send_email_or_throw.mock.calls[0]![0];
    expect(to).toEqual(["donor@test.com"]);
    const text = await render(node, { plainText: true });
    expect(text).toContain("Item: Donation by check");
    expect(text).toContain("Received on: Nov 30, 2026");
  });

  test("a check with a contribution has a receipt for each part, once, with the day it arrived", async () => {
    const pledge_id = await seed_pledge("check");
    await settle({
      from: "cheque",
      pledge_id,
      net: "1000",
      received_on: "2026-11-30",
    });

    const { payload } = enqueued("don-sttl-receipt")[0]!;
    await handle_don_receipt(payload);
    await handle_don_receipt(payload);

    const texts = await Promise.all(
      send_email_or_throw.mock.calls.map(([{ node }]) =>
        render(node, { plainText: true })
      )
    );
    expect(texts).toHaveLength(2);
    for (const text of texts) {
      expect(text).toContain("Item: Donation by check");
      expect(text).toContain("Received on: Nov 30, 2026");
    }
    expect(texts[0]).toContain("900.00");
    expect(texts[1]).toContain("100.00");
  });

  test("a settled pledge's receipt opens the gift's page on the nonprofit's own site", async () => {
    const pledge_id = await seed_pledge("stock");
    const gift_url = "https://freegan.better.giving/gift/tok_1";
    await test_db.current!.db.update(partner_payments).set({ gift_url });
    await settle({ from: "stocks", pledge_id, received_on: "2026-11-30" });

    await handle_don_receipt(enqueued("don-sttl-receipt")[0]!.payload);

    // the gift's receipt, then the contribution's own
    expect(send_email_or_throw).toHaveBeenCalledTimes(2);
    const [gift, tip] = send_email_or_throw.mock.calls.map(([mail]) => mail);
    expect(gift!.to).toEqual(["donor@test.com"]);
    expect(tip!.to).toEqual(["donor@test.com"]);
    const html = await render(gift!.node);
    expect(html).toContain(`href="${gift_url}"`);
    expect(html).not.toContain(`/donations/${pledge_id}`);
    expect(await render(tip!.node)).not.toContain(gift_url);
  });

  test("a stock pledge's receipt names the shares that arrived, not the pledged ones", async () => {
    const pledge_id = await seed_pledge("stock");
    await settle({
      from: "stocks",
      pledge_id,
      stock_shares: "9.5",
      received_on: "2026-11-30",
    });

    const stock = { name: "ACME Corporation", ticker: "ACME", shares: 9.5 };
    expect(enqueued("don-sttl-receipt")[0]!.payload.stock).toEqual(stock);
    // the donor's copy reads the donation again
    expect((await donation_get(pledge_id))!.stock).toEqual(stock);
  });

  test.each([
    ["stock", "cheque", "is a stock pledge, so set the method to Stocks."],
    ["ira_qcd", "stocks", "is an IRA pledge, so set the method to Cheque."],
    ["check", "stocks", "is a cheque pledge, so set the method to Cheque."],
  ] as const)(
    "a %s pledge recorded as %s is sent to the other method, before and after the preview",
    async (method, from, refusal) => {
      const input = { from, net: "50", pledge_id: await seed_pledge(method) };
      const { error } = await preview(input);
      expect(error).toContain(refusal);
      expect(await settle({ ...input, received_on: "2026-11-30" })).toEqual({
        ok: false,
        error,
      });
      expect(await dist_rows()).toHaveLength(0);
    }
  );

  test.each([
    ["stock", "stocks"],
    ["check", "cheque"],
  ] as const)(
    "a second settlement of the same %s pledge is refused and adds nothing",
    async (method, from) => {
      const pledge_id = await seed_pledge(method);
      const input = { from, pledge_id, received_on: "2026-11-30" };
      await settle(input);

      const res = await settle({ ...input, net: "75" });

      expect(res).toEqual({
        ok: false,
        error: expect.stringContaining("already recorded"),
      });
      expect(await dist_rows()).toHaveLength(1);
      expect(enqueued("don-sttl-receipt")).toHaveLength(1);
    }
  );

  test("an id that is no pledge, or another nonprofit's, is refused before and after the preview", async () => {
    const gift = await seed_gift();
    const pledge_id = await seed_pledge("stock");
    const cases = [
      { pledge_id: gift, npo_id: String(npo_id) },
      { pledge_id, npo_id: String(other_npo_id) },
      { pledge_id: "nothing-here", npo_id: String(npo_id) },
    ];

    for (const c of cases) {
      const input = { ...c, from: "stocks", net: "50" };
      const { preview: shown, error } = await preview(input);
      expect(shown).toBeNull();
      expect(error).toContain(c.pledge_id);
      expect(await settle({ ...input, received_on: "2026-11-30" })).toEqual({
        ok: false,
        error,
      });
    }
    expect(await dist_rows()).toHaveLength(0);
  });

  test("the form asks for a pledge once one was made, a settled one included", async () => {
    const asked = async () => (await preview({})).has_pledges;
    // a card gift made on a nonprofit's own site is no pledge
    const gift = await seed_gift();
    const db = test_db.current!.db;
    await seed_partner(db, { npo_id: other_npo_id, donation_id: gift });
    await db.update(partner_payments).set({
      response: { id: gift, client: { provider: "stripe", token: "secret" } },
    });
    expect(await asked()).toBe(false);

    const pledge_id = await seed_pledge("ira_qcd");
    expect(await asked()).toBe(true);

    // whoever settles it next has to be able to name it, to be refused
    await settle({ from: "cheque", pledge_id, received_on: "2026-11-30" });
    expect(await asked()).toBe(true);
  });

  test("the preview names the pledge's donor, and its nonprofit when none is picked", async () => {
    const pledge_id = await seed_pledge("ira_qcd");

    const res = await preview({ from: "cheque", net: "1000", pledge_id });

    expect(res).toMatchObject({
      preview: { npo_name: "Freegan Food Foundation" },
      error: null,
      donor: { name: "Ada Lovelace", email: "donor@test.com" },
    });
  });
});
