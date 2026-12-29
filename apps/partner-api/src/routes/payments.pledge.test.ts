import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { BROKERAGE, emails } from "@/constants/common";
import type { IMsg } from "@/queue/types";
import { seed_npo, seed_user } from "$/__tests__/fixtures/funds";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const enqueue = vi.hoisted(() => vi.fn(async (..._msgs: IMsg[]) => {}));

vi.mock("$/kit/queue", () => ({
  schedule: vi.fn(async () => {}),
  enqueue,
}));
vi.mock("$/email", () => ({
  send_email: vi.fn(async () => ({ data: { id: "email-1" } })),
}));
vi.mock("$/kit/slack", () => ({
  aws_monitor: { send_alert: vi.fn(async () => new Response()) },
  fiat_monitor: { send_alert: vi.fn(async () => new Response()) },
}));
vi.mock("@/errors/report", () => ({
  report_error: vi.fn(),
  report_degraded: vi.fn(),
  report_null: () => null,
  report_resp: (err: unknown) => {
    throw err;
  },
}));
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

const { create_test_db } = await import("$/pg/test-utils/pglite");
const { donation_donors, donation_tributes, donations } =
  await import("$/pg/schema/donation");
const { user } = await import("$/pg/schema/auth");
const { npos } = await import("$/pg/schema/npo");
const { partner_events, partner_keys, partner_payments, partner_tenants } =
  await import("$/pg/schema/partner");
const { rate_limit_windows } = await import("$/pg/schema/rate-limit");
const { campaigns } = await import("$/pg/schema/campaign");
const { hosted_sites } = await import("$/pg/schema/hosted-sites");
const { donation_get } = await import("$/pg/queries/donation");
const { partner_gift_url } = await import("$/pg/queries/partner-payment");
const { readiness } = await import("$/partner/readiness");
const { mint_key } = await import("$/partner/keys");
const { action } = await import("./payments");
const { loader: payment_loader } = await import("./payments.$id");
const { action: told_action } = await import("./payments.$id.told");

type Db = Parameters<typeof mint_key>[0];
const db = () => test_db.current!.db;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  vi.clearAllMocks();
  await db().delete(partner_events);
  await db().delete(partner_payments);
  await db().delete(donations);
  await db().delete(rate_limit_windows);
  await db().delete(partner_keys);
  await db().delete(partner_tenants);
  await db().delete(campaigns);
  await db().delete(npos);
  await db().delete(user);
});

/** a nonprofit's site: its name, and the key its requests carry */
const seed = async (
  over: Parameters<typeof seed_npo>[1] = {},
  staff_email = "ada@test.com"
) => {
  const staff = (await seed_user(db(), staff_email))!;
  const npo = (await seed_npo(db(), {
    registration_number: "EIN-PLEDGE",
    name: "River School",
    donate_methods: ["stripe", "stocks", "ira_qcd"],
    ...over,
  }))!;
  const { key } = await mint_key(db() as unknown as Db, {
    npo_id: npo.id,
    minted_by: staff.id,
  });
  return { npo, key };
};

/** Better Giving as the site names it to donors */
const sponsor_of = async (npo_id: number) =>
  (await readiness(db() as unknown as Db, npo_id)).sponsor;

const NOTHING = {
  gift: 0,
  gift_fee_cover: 0,
  contribution: 0,
  contribution_fee_cover: 0,
};

const common = {
  currency: "USD",
  contribution_offered: true,
  deployment_origin: "https://giving.example.org",
  donor: { email: "Donor@Example.org", first_name: "Dee", last_name: "Ray" },
  form: { id: "form-1", name: "Give" },
};

const stock_body = (patch: Record<string, unknown> = {}) => ({
  ...common,
  gift_id: "gift-s1",
  method: "stock",
  amount: NOTHING,
  stock: { ticker: "ACME", shares: "10.5", contribution_shares: "0.5" },
  ...patch,
});

const ira_body = (patch: Record<string, unknown> = {}) => ({
  ...common,
  gift_id: "gift-i1",
  method: "ira_qcd",
  amount: { ...NOTHING, gift: 500_000, contribution: 50_000 },
  custodian: "T. Rowe & Co",
  ...patch,
});

const check_body = (patch: Record<string, unknown> = {}) => ({
  ...common,
  gift_id: "gift-c1",
  method: "check",
  amount: { ...NOTHING, gift: 25_000, contribution: 2_500 },
  ...patch,
});

const BODY = { stock: stock_body, ira_qcd: ira_body, check: check_body };

const send = (
  handler: (args: never) => unknown,
  path: string,
  key: string,
  params: Record<string, string>,
  payload?: unknown
) =>
  handler({
    request: new Request(`https://app.test/api/partner/v1/${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${key}`,
      },
      ...(payload !== undefined && { body: JSON.stringify(payload) }),
    }),
    params,
    context: {},
  } as never) as Promise<Response>;

const post = (key: string, payload: unknown) =>
  send(action, "payments", key, {}, payload);
const tell = (key: string, id: string) =>
  send(told_action, `payments/${id}/told`, key, { id });

describe("POST /payments, a pledge", () => {
  test("a stock gift answers where to send the shares, and is recorded as an unpaid donation with its donor and tribute", async () => {
    const { npo, key } = await seed();
    const sponsor = await sponsor_of(npo.id);

    const res = await post(
      key,
      stock_body({ tribute: { kind: "honor", honoree: "Ann Ray" } })
    );

    expect(res.status).toBe(200);
    const answer = await res.json();
    expect(answer).toEqual({
      id: expect.any(String),
      amount_usd: {
        gift: 0,
        gift_fee_cover: 0,
        contribution: 0,
        contribution_fee_cover: 0,
      },
      usd_per_unit: "1",
      client: { provider: "pledge", token: answer.id },
      transfer: {
        // no campaign and no `reference`: the nonprofit's name
        reference: "River School",
        contact_email: emails.hi,
        ein: sponsor.ein,
        ticker: "ACME",
        shares: "10.5",
        contribution_shares: "0.5",
        deliver_to: BROKERAGE.deliver_to,
        dtc_number: BROKERAGE.dtc,
        account_number: BROKERAGE.account_no,
        account_name: sponsor.legal_name,
      },
    });
    const [don] = await db().select().from(donations);
    expect(don).toMatchObject({
      id: answer.id,
      status: "intent",
      via: "stocks",
      source: "partner-api",
      frequency: "one-time",
    });
    const [donor] = await db().select().from(donation_donors);
    expect(donor).toMatchObject({
      email: "donor@example.org",
      name: "Dee Ray",
    });
    const [tribute] = await db().select().from(donation_tributes);
    expect(tribute).toMatchObject({
      donation_id: answer.id,
      name: "Ann Ray",
    });
  });

  test("an ira gift answers who the check is made to, for the gift and the contribution together", async () => {
    const { npo, key } = await seed();
    const sponsor = await sponsor_of(npo.id);

    const res = await post(key, ira_body({ reference: "Spring Fund" }));

    expect(res.status).toBe(200);
    const { id, transfer } = await res.json();
    expect(transfer).toEqual({
      reference: "Spring Fund",
      contact_email: emails.hi,
      ein: sponsor.ein,
      amount_minor: 550_000,
      custodian: "T. Rowe & Co",
      payee_name: sponsor.legal_name,
      mailing_address: sponsor.address,
    });
    const [don] = await db().select().from(donations);
    expect(don).toMatchObject({
      id,
      status: "intent",
      via: "ira_qcd",
      amount_base: 5000,
      amount_tip: 500,
    });
  });

  test("a check answers its payee, address and memo, for the gift and the contribution together", async () => {
    const { npo, key } = await seed();
    const sponsor = await sponsor_of(npo.id);

    const res = await post(key, check_body({ reference: "RIVER-7Q2D" }));

    expect(res.status).toBe(200);
    const { id, transfer } = await res.json();
    expect(transfer).toEqual({
      reference: "RIVER-7Q2D",
      contact_email: emails.hi,
      ein: sponsor.ein,
      amount_minor: 27_500,
      payee_name: sponsor.legal_name,
      mailing_address: sponsor.address,
      memo: "RIVER-7Q2D, River School",
    });
    const [don] = await db().select().from(donations);
    expect(don).toMatchObject({
      id,
      status: "intent",
      via: "cheque",
      amount_base: 250,
      amount_tip: 25,
    });
  });

  test("a check sent with no reference has the nonprofit's name in its memo once", async () => {
    const { key } = await seed();

    const res = await post(key, check_body());

    expect((await res.json()).transfer.memo).toBe("River School");
  });

  test.each([
    ["one character", "Société Générale & Núñez".normalize("NFC")],
    ["a letter and its mark", "Société Générale & Núñez".normalize("NFD")],
  ])(
    "a custodian's accented letters are letters, each sent as %s",
    async (_, custodian) => {
      const { key } = await seed();

      const res = await post(key, ira_body({ custodian }));

      expect(res.status).toBe(200);
      expect((await res.json()).transfer.custodian).toBe(custodian);
    }
  );

  test("a pledge to a campaign is credited to it, and quotes its name", async () => {
    const { npo, key } = await seed();
    const [staff] = await db().select().from(user);
    await db().insert(campaigns).values({
      id: "campaign-1",
      owner_npo_id: npo.id,
      creator_id: staff!.id,
      name: "Winter drive",
      slug: "winter-drive",
      status: "live",
    });

    const res = await post(
      key,
      ira_body({ campaign: { id: "campaign-1", name: "Winter drive" } })
    );

    expect(res.status).toBe(200);
    const { id, transfer } = await res.json();
    expect(transfer.reference).toBe("Winter drive");
    expect((await donation_get(id))!.campaign_id).toBe("campaign-1");
  });

  const STOCK = stock_body().stock;
  test.each([
    ["stock", "ticker", { stock: { ...STOCK, ticker: "ACNE" } }],
    ["stock", "shares", { stock: { ...STOCK, shares: "11" } }],
    [
      "stock",
      "contribution shares",
      { stock: { ...STOCK, contribution_shares: "1" } },
    ],
    ["ira_qcd", "custodian", { custodian: "Another Custodian" }],
    ["check", "amount", { amount: { ...NOTHING, gift: 27_500 } }],
  ] as const)(
    "a repeated %s gift id answers the first pledge, and one with another %s is a conflict",
    async (method, _, changed) => {
      const { key } = await seed();
      const first = await (await post(key, BODY[method]())).json();

      // the reference is not what makes a request the same one
      const again = await post(key, BODY[method]({ reference: "Else" }));
      const other = await post(key, BODY[method](changed));

      expect(again.status).toBe(200);
      expect(await again.json()).toEqual(first);
      expect(other.status).toBe(409);
      expect(await db().select().from(donations)).toHaveLength(1);
    }
  );

  test.each([
    ["stock with no shares named", stock_body({ stock: undefined }), "stock"],
    [
      "stock priced in dollars",
      stock_body({ amount: { ...NOTHING, gift: 5000 } }),
      "amount",
    ],
    [
      "a ticker over 10 characters",
      stock_body({ stock: { ...STOCK, ticker: "ACMECORPCOM" } }),
      "stock.ticker",
    ],
    [
      "shares with 7 decimals",
      stock_body({ stock: { ...STOCK, shares: "10.1234567" } }),
      "stock.shares",
    ],
    [
      "a contribution of every share",
      stock_body({
        stock: { ticker: "ACME", shares: "2", contribution_shares: "2" },
      }),
      "stock.contribution_shares",
    ],
    [
      "contribution shares the form never offered",
      stock_body({ contribution_offered: false }),
      "stock.contribution_shares",
    ],
    ["an ira gift of nothing", ira_body({ amount: NOTHING }), "amount.gift"],
    ["a check of nothing", check_body({ amount: NOTHING }), "amount.gift"],
    [
      "a covered fee",
      ira_body({ amount: { ...NOTHING, gift: 5000, gift_fee_cover: 100 } }),
      "amount",
    ],
    [
      "a web address for staff to click",
      ira_body({ custodian: "evil.example.com" }),
      "custodian",
    ],
  ])("%s is refused, and pledges nothing", async (_, payload, path) => {
    const { key } = await seed();

    const res = await post(key, payload);

    expect(res.status).toBe(400);
    expect((await res.json()).errors).toMatchObject([{ path }]);
    expect(await db().select().from(donations)).toHaveLength(0);
  });

  test.each(["stock", "ira_qcd"] as const)(
    "a nonprofit with %s gifts off is refused",
    async (method) => {
      const { key } = await seed({ donate_methods: ["stripe"] });

      const res = await post(key, BODY[method]());

      expect(res.status).toBe(422);
      expect(await res.json()).toMatchObject({ code: "unsupported" });
      expect(await db().select().from(donations)).toHaveLength(0);
    }
  );

  test("saves donor.address on a pledge donation, mapping postal_code to zip_code", async () => {
    const { key } = await seed();
    const payload = BODY.check();
    const res = await post(key, {
      ...payload,
      donor: {
        ...payload.donor,
        address: {
          street: "123 Main St, Apt 4",
          city: "Austin",
          state: "TX",
          postal_code: "78701",
          country: "United States",
        },
      },
    });

    expect(res.status).toBe(200);
    const { id } = await res.json();
    const don = await donation_get(id);
    expect(don).toMatchObject({
      from_addr_street: "123 Main St, Apt 4",
      from_addr_city: "Austin",
      from_addr_state: "TX",
      from_addr_zip_code: "78701",
      from_addr_country: "United States",
    });
  });

  test("saves tribute.notify.message on a pledge donation", async () => {
    const { key } = await seed();
    const res = await post(
      key,
      stock_body({
        tribute: {
          kind: "honor",
          honoree: "Ann Ray",
          notify: {
            name: "Sam Ray",
            email: "sam@example.org",
            message: "  With gratitude.  ",
          },
        },
      })
    );

    expect(res.status).toBe(200);
    const { id } = await res.json();
    const [tribute] = await db().select().from(donation_tributes);
    expect(tribute).toMatchObject({
      donation_id: id,
      name: "Ann Ray",
      notif_email: "sam@example.org",
      notif_fullname: "Sam Ray",
      notif_msg: "With gratitude.",
    });
  });
});

describe("POST /payments, a pledge's gift_url", () => {
  const GIFT_URL = "https://river.better.giving/gift/tok_1";
  const seed_with_site = async () => {
    const { npo, key } = await seed();
    await db()
      .insert(hosted_sites)
      .values({ npo_id: npo.id, label: "river", state: "live" });
    return key;
  };

  test.each(["stock", "ira_qcd"] as const)(
    "a %s pledge stores the gift's page on the nonprofit's own site, and its answer leaves it out",
    async (method) => {
      const key = await seed_with_site();

      const res = await post(key, BODY[method]({ gift_url: GIFT_URL }));

      expect(res.status).toBe(200);
      const made = await res.text();
      expect(await partner_gift_url(JSON.parse(made).id)).toBe(GIFT_URL);
      expect(made).not.toContain("tok_1");
    }
  );

  test.each(["stock", "ira_qcd"] as const)(
    "a %s pledge with a page on another host is refused, and pledges nothing",
    async (method) => {
      const key = await seed_with_site();

      const res = await post(
        key,
        BODY[method]({ gift_url: "https://evil.example.com/gift/tok_1" })
      );

      expect(res.status).toBe(400);
      expect((await res.json()).errors).toMatchObject([{ path: "gift_url" }]);
      expect(await db().select().from(donations)).toHaveLength(0);
      expect(await db().select().from(partner_payments)).toHaveLength(0);
    }
  );
});

describe("GET /payments/{id}, a pledge", () => {
  test("a check that hasn't arrived reads pending at what was pledged, mailed or not", async () => {
    const { key } = await seed();
    const { id } = await (await post(key, check_body())).json();
    await tell(key, id);

    const res = await (payment_loader({
      request: new Request(`https://app.test/api/partner/v1/payments/${id}`, {
        headers: { authorization: `Bearer ${key}` },
      }),
      params: { id },
      context: {},
    } as never) as Promise<Response>);

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      id,
      status: "pending",
      method: "check",
      amount: { ...NOTHING, gift: 25_000, contribution: 2_500 },
    });
    // the mail to staff, and no receipt
    expect(enqueue.mock.calls.flat().map((m) => m.id)).toEqual(["pledge-told"]);
  });
});

describe("POST /payments/{id}/told", () => {
  test.each(["stock", "ira_qcd", "check"] as const)(
    "staff are told of a %s gift once, however often the donor says it was sent",
    async (method) => {
      const { key } = await seed();
      const { id } = await (await post(key, BODY[method]())).json();
      expect(enqueue).not.toHaveBeenCalled();

      const first = await tell(key, id);
      const again = await tell(key, id);

      expect(first.status).toBe(200);
      const told = await first.json();
      expect(told).toEqual({ id, told_at: expect.any(String) });
      expect(await again.json()).toEqual(told);
      expect(enqueue).toHaveBeenCalledTimes(1);
      expect(enqueue.mock.calls[0]![0]).toMatchObject({
        id: "pledge-told",
        payload: { id },
      });
    }
  );

  test("a mail that can't be queued leaves the gift untold, so the site's retry tells staff", async () => {
    const { key } = await seed();
    const { id } = await (await post(key, stock_body())).json();
    enqueue.mockRejectedValueOnce(new Error("queue down"));

    await tell(key, id).catch(() => null);
    const retry = await tell(key, id);

    expect(retry.status).toBe(200);
    expect(enqueue).toHaveBeenCalledTimes(2);
  });

  test("a payment that is no pledge is not found, and no one is told", async () => {
    const { key } = await seed();
    const { id } = await (await post(key, stock_body())).json();
    await db().update(partner_payments).set({ method: "card" });

    const res = await tell(key, id);

    expect(res.status).toBe(404);
    expect(enqueue).not.toHaveBeenCalled();
  });

  test("another nonprofit's pledge is not found, and no one is told", async () => {
    const { key } = await seed();
    const { id } = await (await post(key, stock_body())).json();
    const other = await seed(
      { registration_number: "EIN-OTHER" },
      "bob@test.com"
    );

    const res = await tell(other.key, id);

    expect(res.status).toBe(404);
    expect(enqueue).not.toHaveBeenCalled();
  });
});
