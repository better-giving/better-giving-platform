import { render } from "react-email";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import {
  bitcoin_arrival,
  confirmed_bitcoin,
} from "#/__tests__/fixtures/bitcoin-arrival";
import { seed_npo } from "$/__tests__/fixtures/funds";
import { seed_partner } from "$/__tests__/fixtures/partner";
import { doc_args } from "$/__tests__/fixtures/route-args";
import {
  donation_donors,
  donation_recipients,
  donations,
} from "$/pg/schema/donation";
import { create_test_db, type TestDb } from "$/pg/test-utils/pglite";
import { handle_don_match } from "../api.q-handler.$event/handle-don-match";
import { handle_don_match_chase } from "../api.q-handler.$event/handle-don-match-chase";
import { action } from "./api";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
vi.mock("$/pg/db", () => ({
  db: new Proxy(
    {},
    {
      get(_, key) {
        return Reflect.get(test_db.current!.db, key);
      },
    }
  ),
}));
const send_email = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ data: { id: "sent" } })
);
vi.mock("$/email", () => ({ send_email }));
vi.mock("$/kit/queue", () => ({ schedule: vi.fn() }));
vi.mock("$/pg/queries/user", () => ({
  npo_admins: async () => [{ email: "admin@example.org" }],
}));
vi.mock("#/.server/auth", () => ({
  get_session: async () => ({ user: { email: "donor@example.org" } }),
}));
vi.mock("#/.server/cookie", () => ({
  donations_cookie: { parse: async () => null },
}));
vi.mock("#/.server/toast", () => ({ dataWithSuccess: vi.fn() }));

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30000);

afterAll(async () => {
  await test_db.current?.client.close();
});

async function post(id: string, fields: Record<string, string>) {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) body.set(name, value);
  const request = new Request(`https://app.test/donations/${id}`, {
    method: "POST",
    body,
  });
  await action({ ...doc_args(request), params: { id } } as Parameters<
    typeof action
  >[0]);
}

test.each([
  {
    status: "settled" as const,
    currency: "JPY",
    upusd: 1 / 0.00674,
    base: 1000,
    tip: 150,
    fee: 35,
    amount: {
      gift: 1000,
      contribution: 150,
      gift_fee_cover: 30,
      contribution_fee_cover: 5,
    },
    expected: /1000 JPY\s+\(?approx\. 6\.75 USD/,
  },
  {
    status: "settled" as const,
    ...bitcoin_arrival,
    expected: /0\.00019992 BTC\s+\(?approx\. 10\.04 USD/,
  },
  {
    status: "confirmed" as const,
    ...confirmed_bitcoin,
    expected: /0\.001 BTC\s+\(?approx\. 50\.00 USD/,
  },
])(
  "notices for a $status $currency gift show its received amount and dollar share",
  async (payment) => {
    send_email.mockClear();
    const { status, currency, upusd, base, tip, fee, amount, expected } =
      payment;
    const id = `gift-${currency}-${status}`;
    const db = test_db.current!.db;
    const npo = (await seed_npo(db, {
      registration_number: `EIN-${currency}-${status}`,
    }))!;
    const crypto = currency === "BTC";
    await db.insert(donations).values({
      id,
      status,
      currency,
      upusd,
      amount_base: base,
      amount_tip: tip,
      amount_fee_allowance: fee,
      frequency: "one-time",
      source: "partner-api",
      via: crypto ? "crypto:btc" : "stripe:card",
    });
    await db.insert(donation_recipients).values({
      donation_id: id,
      npo_id: npo.id,
      name: npo.name,
      type: "npo",
    });
    await db.insert(donation_donors).values({
      donation_id: id,
      email: "donor@example.org",
      name: "Test Donor",
      company_name: "Acme",
    });
    await seed_partner(db, {
      donation_id: id,
      npo_id: npo.id,
      method: crypto ? "crypto" : "card",
      currency: crypto ? "USD" : currency,
      amount: "quote" in payment ? payment.quote : amount,
      arrival:
        crypto && status === "settled"
          ? {
              coin: currency,
              coin_amount: "0.00023238",
              valued_by: "arrival_rate",
              repeat_of: null,
              amount,
            }
          : undefined,
    });

    await post(id, { type: "private_msg", msg: "Thanks for your work" });
    await post(id, {
      type: "tribute",
      full_name: "Jane Doe",
      "notif.to_email": "friend@example.org",
      "notif.to_fullname": "A Friend",
      "notif.from_msg": "For Jane",
    });
    await handle_don_match({ id, from_company_name: "Acme" });
    await handle_don_match_chase({ id });
    await post(id, { type: "filed" });

    expect(send_email).toHaveBeenCalledTimes(5);
    for (const [mail] of send_email.mock.calls) {
      const text = await render(mail.node, { plainText: true });
      expect.soft(text, mail.subject).toMatch(expected);
    }
  }
);
