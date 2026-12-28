import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
vi.mock("$/pg/db", () => ({
  db: new Proxy({} as any, {
    get(_, prop) {
      return (test_db.current!.db as any)[prop];
    },
  }),
}));
const send_email_or_throw = vi.hoisted(() => vi.fn(async (_: any) => ({})));
vi.mock("$/email", () => ({ send_email_or_throw }));

import { render } from "react-email";
import { seed_npo } from "$/__tests__/fixtures/funds";
import type { DbOrTx } from "$/pg/queries/helpers";
import {
  donation_donors,
  donation_recipients,
  donations,
} from "$/pg/schema/donation";
import { type IPartnerPledge, partner_payments } from "$/pg/schema/partner";
import { create_test_db } from "$/pg/test-utils/pglite";
import { handle_pledge_told } from "./handle-pledge-told";

const db = () => test_db.current!.db;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

let npo_id: number;
beforeEach(async () => {
  vi.clearAllMocks();
  await db().delete(partner_payments);
  await db().delete(donations);
  npo_id ??= (await seed_npo(db(), { name: "River School" }))!.id;
});

const seed = async (
  pledge: IPartnerPledge,
  { status = "intent", contribution = 0 } = {}
) => {
  const id = "don-pledge";
  const total = pledge.method === "stock" ? 0 : pledge.amount_minor;
  await db()
    .insert(donations)
    .values({
      id,
      upusd: 1,
      status: status as "intent",
      amount_base: 0,
      amount_tip: 0,
      amount_fee_allowance: 0,
      currency: "USD",
      frequency: "one-time",
      source: "partner-api",
      via: "stocks",
    });
  await db()
    .insert(donation_recipients)
    .values({ donation_id: id, npo_id, name: "River School", type: "npo" });
  await db()
    .insert(donation_donors)
    .values({ donation_id: id, email: "dee@example.org", name: "Dee Ray" });
  await db()
    .insert(partner_payments)
    .values({
      npo_id,
      gift_id: "gift-1",
      fingerprint: "f",
      method: pledge.method,
      currency: "USD",
      amount: {
        gift: total - contribution,
        gift_fee_cover: 0,
        contribution,
        contribution_fee_cover: 0,
      },
      attribution: {
        contribution_offered: true,
        deployment_origin: "https://giving.example.org",
        form: { id: "form-1", name: "Give" },
      },
      donation_id: id,
      response: { id, client: { provider: "pledge", token: id }, pledge },
    });
  return id;
};

const mailed = async () => {
  expect(send_email_or_throw).toHaveBeenCalledTimes(1);
  const { node, to, subject } = send_email_or_throw.mock.calls[0]![0];
  expect(to).toEqual(["activity-a@staff.test", "activity-b@staff.test"]);
  expect(subject).toMatch(/^\[Test\] /);
  return render(node, { plainText: true });
};

const STOCK: IPartnerPledge = {
  method: "stock",
  reference: "Spring Fund",
  ticker: "ACME",
  shares: "10.5",
  contribution_shares: "0.25",
};

describe("the mail telling staff a pledge is on its way", () => {
  test("a stock pledge names its shares, donor and the donation staff settle it on", async () => {
    const id = await seed(STOCK);

    await handle_pledge_told(db() as unknown as DbOrTx, { id });

    const text = await mailed();
    for (const said of [
      id,
      "Spring Fund",
      "River School",
      "ACME",
      "10.5",
      "0.25",
      "Dee Ray",
      "dee@example.org",
    ]) {
      expect(text).toContain(said);
    }
    // it was pledged in shares: there is no price to show
    expect(text).not.toContain("$");
  });

  test("an ira pledge names the whole distribution, the contribution in it and the custodian", async () => {
    const id = await seed(
      {
        method: "ira_qcd",
        reference: "Spring Fund",
        amount_minor: 550_000,
        custodian: "T. Rowe & Co",
      },
      { contribution: 50_000 }
    );

    await handle_pledge_told(db() as unknown as DbOrTx, { id });

    const text = await mailed();
    expect(text).toContain("$5500.00");
    expect(text).toContain("$500.00");
    expect(text).toContain("T. Rowe & Co");
  });

  test("a check pledge is named as staff record it, with the reference in its memo, its amount and the contribution in it", async () => {
    const id = await seed(
      { method: "check", reference: "RIVER-7Q2D", amount_minor: 27_500 },
      { contribution: 2_500 }
    );

    await handle_pledge_told(db() as unknown as DbOrTx, { id });

    const text = await mailed();
    expect(text).toContain("Cheque Donation");
    expect(text).toContain("RIVER-7Q2D");
    expect(text).toContain("$275.00");
    expect(text).toContain("$25.00");
  });

  test("a pledge settled before its mail went out sends none", async () => {
    const id = await seed(STOCK, { status: "settled" });

    await handle_pledge_told(db() as unknown as DbOrTx, { id });

    expect(send_email_or_throw).not.toHaveBeenCalled();
  });
});
