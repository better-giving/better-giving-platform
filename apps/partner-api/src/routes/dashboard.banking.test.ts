import { eq } from "drizzle-orm";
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
import { seed_npo } from "$/__tests__/fixtures/funds";
import { seed_held } from "$/__tests__/fixtures/owed";
import type { TestDb } from "$/pg/test-utils/pglite";
import {
  seed_hosted_member,
  site_get,
  site_write,
} from "../__tests__/fixtures/partner-dashboard";

const t = vi.hoisted(() => ({ current: null as TestDb | null }));
const wise_account = vi.hoisted(() => vi.fn());
vi.mock("$/pg/db", () => ({
  db: new Proxy({}, { get: (_, p) => Reflect.get(t.current!.db, p) }),
}));
vi.mock("@/errors/report", () => ({
  report_error: vi.fn(),
  report_degraded: vi.fn(),
  report_degraded_null: vi.fn(() => null),
}));
vi.mock("$/kit/queue", () => ({ schedule: vi.fn(async () => {}) }));
vi.mock("$/kit/wise", () => ({ wise: { v2_account: wise_account } }));

const { create_test_db } = await import("$/pg/test-utils/pglite");
const { banking_apps } = await import("$/pg/schema/banking");
const { dists } = await import("$/pg/schema/dist");
const { donations } = await import("$/pg/schema/donation");
const { hosted_sites } = await import("$/pg/schema/hosted-sites");
const { npos } = await import("$/pg/schema/npo");
const { partner_members } = await import("$/pg/schema/partner");
const { payouts, settlements } = await import("$/pg/schema/payout");
const { rate_limit_windows } = await import("$/pg/schema/rate-limit");
const banking = await import("./dashboard.banking");
const bank_method = await import("./dashboard.banking.$bank_id");

const db = () => t.current!.db;

beforeAll(async () => {
  t.current = await create_test_db();
}, 30_000);
afterAll(async () => {
  await t.current?.client.close();
});
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-25T10:00:00.000Z"));
  wise_account.mockReset();
  for (const tb of [
    rate_limit_windows,
    partner_members,
    hosted_sites,
    payouts,
    settlements,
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

let seq = 0;
const hosted = async (over: Parameters<typeof seed_npo>[1] = {}) => {
  const npo = (await seed_npo(db(), {
    name: "Bright Path Trust",
    registration_number: `EIN-BANK-${seq++}`,
    ...over,
  }))!;
  await seed_hosted_member(db(), npo.id);
  return npo.id;
};

const no_money = async () => {
  const npo = (await seed_npo(db(), {
    registration_number: `EIN-BANK-NO-${seq++}`,
  }))!;
  await seed_hosted_member(db(), npo.id, {
    members: [{ email: "pat@example.org", money: false }],
  });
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

describe("GET /dashboard/banking", () => {
  test("the filed methods without a statement url, has_bank from the default", async () => {
    const id = await hosted();
    await db()
      .insert(banking_apps)
      .values([
        {
          id: "101",
          npo_id: id,
          status: "default",
          bank_summary: "Chase ****1234",
          bank_statement_url: "https://files.test/statement.pdf",
          date_created: "2026-06-01T00:00:00.000Z",
          updated_at: "2026-06-15T00:00:00.000Z",
        },
        {
          id: "102",
          npo_id: id,
          status: "rejected",
          bank_summary: "BDO ****9876",
          rejection_reason: "Statement name does not match",
          date_created: "2026-05-01T00:00:00.000Z",
        },
      ]);

    const r = await json(
      await banking.loader(site_get(id, "/dashboard/banking"))
    );

    expect(r.status).toBe(200);
    expect(r.cc).toBe("no-store");
    expect(r.body.has_bank).toBe(true);
    expect(r.body.bank_pending).toBe(false);
    expect(r.body.stripe).toEqual({ status: "not_connected" });
    expect(r.body.held).toBeNull();
    expect(r.body.methods).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "101",
          summary: "Chase ****1234",
          status: "default",
          has_statement: true,
          created_at: "2026-06-01T00:00:00.000Z",
          updated_at: "2026-06-15T00:00:00.000Z",
        }),
        expect.objectContaining({
          id: "102",
          status: "rejected",
          rejection_reason: "Statement name does not match",
        }),
      ])
    );
    expect(JSON.stringify(r.body)).not.toContain("files.test");
  });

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
  ] as const)("%s: what the bank flags say", async (_, statuses, flags) => {
    const id = await hosted();
    await db()
      .insert(banking_apps)
      .values(
        statuses.map((status, i) => ({
          id: `${301 + i}`,
          npo_id: id,
          status,
        }))
      );

    const r = await json(
      await banking.loader(site_get(id, "/dashboard/banking"))
    );

    expect(r.body).toMatchObject(flags);
  });

  test.each([
    ["manual_wire", true],
    ["wise", false],
  ] as const)("paid by %s: by_hand is %s", async (payout_method, by_hand) => {
    const id = await hosted({ payout_method });

    const r = await json(
      await banking.loader(site_get(id, "/dashboard/banking"))
    );

    expect(r.body.by_hand).toBe(by_hand);
  });

  test.each([
    ["ready", null, "stripe"],
    ["disconnected", "2026-11-01T00:00:00.000Z", "none"],
  ] as const)(
    "a %s stripe account with no bank: the card and what waits",
    async (status, deauthorized_at, rails) => {
      const id = await hosted({
        stripe_account_id: "acct_site",
        stripe_charges_enabled: true,
        stripe_payouts_enabled: true,
        stripe_details_submitted: true,
        // unsynced, the card would ask stripe
        stripe_synced_at: "2026-11-01T00:00:00.000Z",
        stripe_deauthorized_at: deauthorized_at,
      });
      await seed_held(db(), id, 100);

      const r = await json(
        await banking.loader(site_get(id, "/dashboard/banking"))
      );

      expect(r.body.stripe).toEqual({ status });
      expect(r.body.held).toMatchObject({ total_minor: 10000, rails });
    }
  );

  test("paid by manual wire with no bank: nothing waits for one", async () => {
    const id = await hosted({
      payout_method: "manual_wire",
      stripe_account_id: "acct_site",
      stripe_deauthorized_at: "2026-11-01T00:00:00.000Z",
    });
    await seed_held(db(), id, 100);

    const r = await json(
      await banking.loader(site_get(id, "/dashboard/banking"))
    );

    expect(r.body.held).toBeNull();
  });

  test("a member without money access gets 403; a write is 404", async () => {
    const id = await no_money();
    const r = await json(
      await banking.loader(site_get(id, "/dashboard/banking"))
    );
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("member_forbidden");

    const ok = await hosted();
    const w = await json(
      await banking.action(site_get(ok, "/dashboard/banking"))
    );
    expect(w.status).toBe(404);
  });
});

describe("GET /dashboard/banking/{bank_id}", () => {
  test("the filing plus the Wise account fields", async () => {
    const id = await hosted();
    await db().insert(banking_apps).values({
      id: "201",
      npo_id: id,
      status: "approved",
      bank_summary: "Chase ****1234",
    });
    wise_account.mockResolvedValue({
      currency: "USD",
      country: "US",
      type: "aba",
      legalEntityType: "BUSINESS",
      name: { fullName: "Bright Path Trust" },
      displayFields: [{ label: "Account number", value: "****1234" }],
    });

    const r = await json(
      await bank_method.loader(
        site_get(id, "/dashboard/banking/201", { params: { bank_id: "201" } })
      )
    );

    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      id: "201",
      status: "approved",
      account_unavailable: false,
      account: {
        currency: "USD",
        recipient_name: "Bright Path Trust",
        fields: [{ label: "Account number", value: "****1234" }],
      },
    });
  });

  test("a Wise outage leaves the filing up with account_unavailable", async () => {
    const id = await hosted();
    await db().insert(banking_apps).values({
      id: "202",
      npo_id: id,
      status: "approved",
      bank_summary: "Chase ****1234",
    });
    wise_account.mockRejectedValue(new Error("wise down"));

    const r = await json(
      await bank_method.loader(
        site_get(id, "/dashboard/banking/202", { params: { bank_id: "202" } })
      )
    );

    expect(r.status).toBe(200);
    expect(r.body.account).toBeNull();
    expect(r.body.account_unavailable).toBe(true);
  });

  test("another nonprofit's bank and a non-numeric id are 404", async () => {
    const id = await hosted();
    const other = (await seed_npo(db(), { registration_number: "EIN-OTHER" }))!;
    await db().insert(banking_apps).values({
      id: "203",
      npo_id: other.id,
      status: "approved",
      bank_summary: "Theirs ****0000",
    });

    const cross = await json(
      await bank_method.loader(
        site_get(id, "/dashboard/banking/203", { params: { bank_id: "203" } })
      )
    );
    expect(cross.status).toBe(404);
    expect(cross.body.code).toBe("not_found");

    const bad = await json(
      await bank_method.loader(
        site_get(id, "/dashboard/banking/abc", { params: { bank_id: "abc" } })
      )
    );
    expect(bad.status).toBe(404);
  });

  test("a member without money access gets 403; another method is 404", async () => {
    const id = await no_money();
    const r = await json(
      await bank_method.loader(
        site_get(id, "/dashboard/banking/201", { params: { bank_id: "201" } })
      )
    );
    expect(r.status).toBe(403);

    const ok = await hosted();
    await db().insert(banking_apps).values({
      id: "201",
      npo_id: ok,
      status: "approved",
      bank_summary: "Chase ****1234",
    });
    for (const method of ["POST", "PUT"]) {
      const w = await json(
        await bank_method.action(
          site_write(ok, "/dashboard/banking/201", {
            method,
            body: {},
            params: { bank_id: "201" },
          })
        )
      );
      expect(w.status, method).toBe(404);
      expect(w.body.code, method).toBe("not_found");
    }
    const rows = await db()
      .select({ id: banking_apps.id })
      .from(banking_apps)
      .where(eq(banking_apps.npo_id, ok));
    expect(rows).toEqual([{ id: "201" }]);
  });
});
