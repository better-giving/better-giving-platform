import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { seed_npo } from "#/__tests__/fixtures/funds";
import {
  seed_hosted_member,
  site_get,
} from "#/__tests__/fixtures/partner-dashboard";
import type { TestDb } from "$/pg/test-utils/pglite";

const t = vi.hoisted(() => ({ current: null as TestDb | null }));
vi.mock("$/pg/db", () => ({
  db: new Proxy({}, { get: (_, p) => Reflect.get(t.current!.db, p) }),
}));
vi.mock("#/errors/report", () => ({
  report_error: vi.fn(),
  report_degraded: vi.fn(),
  report_degraded_null: vi.fn(() => null),
}));
vi.mock("$/kit/queue", () => ({ schedule: vi.fn(async () => {}) }));

const { create_test_db } = await import("$/pg/test-utils/pglite");
const { banking_apps } = await import("$/pg/schema/banking");
const { dists } = await import("$/pg/schema/dist");
const { donations } = await import("$/pg/schema/donation");
const { hosted_sites } = await import("$/pg/schema/hosted-sites");
const { npos } = await import("$/pg/schema/npo");
const { partner_members } = await import("$/pg/schema/partner");
const { rate_limit_windows } = await import("$/pg/schema/rate-limit");
const { referrer_commissions, referrer_payouts } =
  await import("$/pg/schema/referrer");
const { config } = await import("#/routes/admin.$id.referrals/config");
const { usd_minor } = await import("$/connector/money");
const referrals = await import("./api.partner.v1.dashboard_.referrals");
const earnings =
  await import("./api.partner.v1.dashboard_.referrals_.earnings");
const ref_payouts =
  await import("./api.partner.v1.dashboard_.referrals_.payouts");

const db = () => t.current!.db;
const RID = "REF-BRIGHT";

beforeAll(async () => {
  t.current = await create_test_db();
}, 30_000);
afterAll(async () => {
  await t.current?.client.close();
});
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-25T10:00:00.000Z"));
  for (const tb of [
    rate_limit_windows,
    partner_members,
    hosted_sites,
    referrer_payouts,
    referrer_commissions,
    dists,
    donations,
    banking_apps,
    npos,
  ])
    await db().delete(tb);
});
afterEach(() => {
  vi.useRealTimers();
});

/** a hosted referrer with one referred nonprofit and a gift to it */
const referrer = async () => {
  const npo = (await seed_npo(db(), {
    name: "Bright Path Trust",
    referral_id: RID,
    registration_number: "EIN-REFERRER",
  }))!;
  await seed_hosted_member(db(), npo.id);
  const referred = (await seed_npo(db(), {
    name: "Small Shelter",
    registration_number: "EIN-REFERRED",
    referrer_npo: RID,
  }))!;
  return { id: npo.id, referred_id: referred.id };
};

const json = async (r: unknown) => {
  const res = r as Response;
  return {
    status: res.status,
    cc: res.headers.get("cache-control"),
    body: await res.json(),
  };
};

describe("GET /dashboard/referrals", () => {
  test("everything is empty until a referral id is issued", async () => {
    const npo = (await seed_npo(db()))!;
    await seed_hosted_member(db(), npo.id);

    const r = await json(
      await referrals.loader(site_get(npo.id, "/dashboard/referrals"))
    );

    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      referral_id: null,
      referral_link: null,
      referred: [],
      pending_minor: 0,
      payout_to_summary: null,
      paid_minor: 0,
      payout_minimum_minor: null,
      recent_earnings: [],
    });
  });

  test("the referred nonprofit with the total commission it generated, pending and paid in minor units", async () => {
    const { id, referred_id } = await referrer();
    await db()
      .insert(referrer_commissions)
      .values([
        {
          referrer_npo: RID,
          date: "2026-10-01T00:00:00.000Z",
          donation_id: "don-c1",
          npo_id: referred_id,
          amount: 12.5,
          status: "pending",
        },
        {
          referrer_npo: RID,
          date: "2026-09-01T00:00:00.000Z",
          donation_id: "don-c2",
          npo_id: referred_id,
          amount: 30,
          status: "paid",
        },
      ]);
    await db().insert(banking_apps).values({
      id: "301",
      npo_id: id,
      status: "default",
      bank_summary: "Chase ****1234",
    });

    const r = await json(
      await referrals.loader(site_get(id, "/dashboard/referrals"))
    );

    expect(r.status).toBe(200);
    expect(r.body.referral_id).toBe(RID);
    expect(r.body.referral_link).toContain(`referrer=${RID}`);
    // the paid commission from the referred nonprofit, not $0
    expect(r.body.referred).toEqual([
      {
        id: referred_id,
        name: "Small Shelter",
        until: null,
        total_minor: 3000,
      },
    ]);
    expect(r.body.pending_minor).toBe(1250);
    expect(r.body.payout_to_summary).toBe("Chase ****1234");
    expect(r.body.payout_minimum_minor).toBe(usd_minor(config.pay_min));
  });

  test("paid_minor leaves out a returned payout", async () => {
    const { id } = await referrer();
    await db()
      .insert(referrer_payouts)
      .values([
        {
          referrer_npo: RID,
          date: "2026-10-03T00:00:00.000Z",
          id: "rp-paid-ltd",
          amount: 50,
          transfer_id: 777,
        },
        {
          referrer_npo: RID,
          date: "2026-10-02T12:00:00.000Z",
          id: "rp-ret-ltd",
          amount: 30,
          transfer_id: 778,
          status: "returned",
        },
      ]);

    const r = await json(
      await referrals.loader(site_get(id, "/dashboard/referrals"))
    );

    expect(r.status).toBe(200);
    expect(r.body.paid_minor).toBe(5000);
  });

  test("a member without money access gets 403; a write is 404", async () => {
    const npo = (await seed_npo(db(), {
      referral_id: "REF-OTHER",
      registration_number: "EIN-REF-NOMONEY",
    }))!;
    await seed_hosted_member(db(), npo.id, {
      members: [{ email: "pat@example.org", money: false }],
    });
    const r = await json(
      await referrals.loader(site_get(npo.id, "/dashboard/referrals"))
    );
    expect(r.status).toBe(403);

    const { id } = await referrer();
    const w = await json(
      await referrals.action(site_get(id, "/dashboard/referrals"))
    );
    expect(w.status).toBe(404);
  });
});

describe("GET /dashboard/referrals/earnings", () => {
  test("gifts to referred nonprofits, a page at a time, naming no donor", async () => {
    const { id, referred_id } = await referrer();
    await db()
      .insert(donations)
      .values(
        [1, 2, 3].map((i) => ({
          id: `don-e${i}`,
          upusd: 1,
          status: "settled" as const,
          amount_base: 40,
          amount_tip: 0,
          amount_fee_allowance: 0,
          currency: "USD",
          frequency: "one-time",
          source: "bg-marketplace",
          via: "stripe:card",
        }))
      );
    await db()
      .insert(dists)
      .values(
        [1, 2, 3].map((i) => ({
          id: `d-e${i}`,
          donation_id: `don-e${i}`,
          to_id: referred_id,
          to_name: "Small Shelter",
          status: "settled" as const,
          date_created: `2026-10-0${i}T00:00:00.000Z`,
          amount_denom: "USD",
          net: 40,
        }))
      );

    const first = await json(
      await earnings.loader(
        site_get(id, "/dashboard/referrals/earnings?limit=2")
      )
    );

    expect(first.status).toBe(200);
    expect(first.body.earnings).toHaveLength(2);
    expect(first.body.earnings[0]).toEqual({
      id: "d-e3",
      date: "2026-10-03T00:00:00.000Z",
      nonprofit: { id: referred_id, name: "Small Shelter" },
      status: "pending",
    });
    expect(JSON.stringify(first.body)).not.toMatch(/donor|email/i);
    expect(first.body.next_cursor).toEqual(expect.any(String));

    const second = await json(
      await earnings.loader(
        site_get(
          id,
          `/dashboard/referrals/earnings?limit=2&cursor=${first.body.next_cursor}`
        )
      )
    );
    expect(second.body.earnings).toHaveLength(1);
    expect(second.body.next_cursor).toBeNull();
  });

  test("empty without a referral id; 403 without money access; a write is 404", async () => {
    const npo = (await seed_npo(db()))!;
    await seed_hosted_member(db(), npo.id);
    const r = await json(
      await earnings.loader(site_get(npo.id, "/dashboard/referrals/earnings"))
    );
    expect(r.body).toEqual({ earnings: [], next_cursor: null });

    const no_money = (await seed_npo(db(), {
      registration_number: "EIN-NOMONEY",
      referral_id: "REF-NO",
    }))!;
    await seed_hosted_member(db(), no_money.id, {
      members: [{ email: "pat@example.org", money: false }],
    });
    const f = await json(
      await earnings.loader(
        site_get(no_money.id, "/dashboard/referrals/earnings")
      )
    );
    expect(f.status).toBe(403);

    const w = await json(
      await earnings.action(site_get(npo.id, "/dashboard/referrals/earnings"))
    );
    expect(w.status).toBe(404);
  });
});

describe("GET /dashboard/referrals/payouts", () => {
  test("paid, returned, error and recovered rows, owed history on the first page only", async () => {
    const { id } = await referrer();
    await db()
      .insert(referrer_payouts)
      .values([
        {
          referrer_npo: RID,
          date: "2026-10-03T00:00:00.000Z",
          id: "rp-paid",
          amount: 50,
          transfer_id: 777,
        },
        {
          referrer_npo: RID,
          date: "2026-10-02T12:00:00.000Z",
          id: "rp-ret",
          amount: 30,
          transfer_id: 778,
          status: "returned",
        },
        {
          referrer_npo: RID,
          date: "2026-10-02T00:00:00.000Z",
          id: "rp-err",
          amount: 20,
          error: "bank rejected",
        },
        {
          referrer_npo: RID,
          date: "2026-10-01T00:00:00.000Z",
          id: "rp-rec",
          amount: 0,
        },
      ]);

    const first = await json(
      await ref_payouts.loader(
        site_get(id, "/dashboard/referrals/payouts?limit=3")
      )
    );

    expect(first.status).toBe(200);
    expect(first.body.payouts).toEqual([
      {
        id: "rp-paid",
        date: "2026-10-03T00:00:00.000Z",
        amount_minor: 5000,
        status: "paid",
      },
      {
        id: "rp-ret",
        date: "2026-10-02T12:00:00.000Z",
        amount_minor: 3000,
        status: "returned",
      },
      {
        id: "rp-err",
        date: "2026-10-02T00:00:00.000Z",
        amount_minor: 2000,
        status: "error",
        error: "bank rejected",
      },
    ]);
    expect(first.body).toHaveProperty("owed_history");

    const second = await json(
      await ref_payouts.loader(
        site_get(
          id,
          `/dashboard/referrals/payouts?limit=3&cursor=${first.body.next_cursor}`
        )
      )
    );
    expect(second.body.payouts).toEqual([
      expect.objectContaining({ id: "rp-rec", status: "recovered" }),
    ]);
    expect(second.body).not.toHaveProperty("owed_history");
  });

  test("empty without a referral id; 403 without money access; a write is 404", async () => {
    const npo = (await seed_npo(db()))!;
    await seed_hosted_member(db(), npo.id);
    const r = await json(
      await ref_payouts.loader(site_get(npo.id, "/dashboard/referrals/payouts"))
    );
    expect(r.body).toEqual({
      payouts: [],
      next_cursor: null,
      owed_history: [],
    });

    const no_money = (await seed_npo(db(), {
      registration_number: "EIN-NOMONEY2",
      referral_id: "REF-NO2",
    }))!;
    await seed_hosted_member(db(), no_money.id, {
      members: [{ email: "pat@example.org", money: false }],
    });
    const f = await json(
      await ref_payouts.loader(
        site_get(no_money.id, "/dashboard/referrals/payouts")
      )
    );
    expect(f.status).toBe(403);

    const w = await json(
      await ref_payouts.action(site_get(npo.id, "/dashboard/referrals/payouts"))
    );
    expect(w.status).toBe(404);
  });
});
