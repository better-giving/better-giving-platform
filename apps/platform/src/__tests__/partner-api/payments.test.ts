import { eq } from "drizzle-orm";
import type { ReactElement } from "react";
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
import { seed_npo, seed_user } from "$/__tests__/fixtures/funds";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const pi_create = vi.hoisted(() => vi.fn());
const customer_with_currency = vi.hoisted(() => vi.fn(async () => "cus_1"));

// readiness pushes the `availability.changed` it writes on a tenant's first
// read: an unmocked queue would make the first request wait on the network
// (or fail on the missing qstash env) before it claims the gift
vi.mock("$/kit/queue", () => ({ schedule: vi.fn(async () => {}) }));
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
const report_error = vi.hoisted(() => vi.fn());
const report_degraded = vi.hoisted(() => vi.fn());
vi.mock("@/errors/report", () => ({
  report_error,
  report_degraded,
}));
vi.mock("$/kit/stripe", () => ({
  stripe: { paymentIntents: { create: pi_create } },
}));
const send_email = vi.hoisted(() =>
  vi.fn(
    async (_mail: { to: string[]; subject: string; node: ReactElement }) => ({
      id: "mail-1",
    })
  )
);
vi.mock("$/email", () => ({ send_email_or_throw: send_email }));
vi.mock("$/unit-per-usd", () => ({ unit_per_usd: async () => 1 }));
vi.mock("$/donation-intents/stripe/customer-with-currency", () => ({
  customer_with_currency,
}));
vi.mock("$/donation-intents/stripe/descriptor-suffix", () => ({
  npo_descriptor_suffix: async () => undefined,
}));

const { create_test_db } = await import("$/pg/test-utils/pglite");
const { donation_settlements, donations } =
  await import("$/pg/schema/donation");
const { dists } = await import("$/pg/schema/dist");
const { user } = await import("$/pg/schema/auth");
const { npos } = await import("$/pg/schema/npo");
const { partner_keys, partner_payments, partner_tenants } =
  await import("$/pg/schema/partner");
const { rate_limit_windows } = await import("$/pg/schema/rate-limit");
const { mint_key } = await import("$/partner/keys");
const { npo_donations } = await import("$/pg/queries/dist");
const { donation_get } = await import("$/pg/queries/donation");
const { handle_don_receipt } =
  await import("#/routes/api.q-handler.$event/handle-don-receipt");
const { to_csv_row } = await import("#/routes/admin.$id.donations/helpers");
const { action } = await import("../../../../partner-api/src/routes/payments");
const { loader: read } =
  await import("../../../../partner-api/src/routes/payments.$id");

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
  pi_create.mockResolvedValue({ client_secret: "pi_1_secret_x" });
  await db().delete(partner_payments);
  await db().delete(dists);
  await db().delete(donations);
  await db().delete(rate_limit_windows);
  await db().delete(partner_keys);
  await db().delete(partner_tenants);
  await db().delete(npos);
  await db().delete(user);
});

const seed = async () => {
  const staff = (await seed_user(db(), "ada@test.com"))!;
  const mine = (await seed_npo(db(), {
    registration_number: "EIN-MINE",
    donate_methods: ["stripe"],
  }))!;
  const key = await mint_key(db() as unknown as Db, {
    npo_id: mine.id,
    minted_by: staff.id,
  });
  return { mine, key };
};

const body = (patch: Record<string, unknown> = {}) => ({
  gift_id: "gift-1",
  amount: {
    gift: 5000,
    gift_fee_cover: 150,
    contribution: 750,
    contribution_fee_cover: 30,
  },
  currency: "USD",
  method: "card",
  contribution_offered: true,
  deployment_origin: "https://giving.example.org",
  donor: { email: "Donor@Example.org", first_name: "Dee" },
  form: { id: "form-1", name: "Give" },
  ...patch,
});

const post = (token: string | null, payload: unknown) =>
  action({
    request: new Request("https://app.test/api/partner/v1/payments", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(payload),
    }),
    params: {},
    context: {},
  } as never);

const get = (token: string, id: string) =>
  read({
    request: new Request(`https://app.test/api/partner/v1/payments/${id}`, {
      headers: { authorization: `Bearer ${token}` },
    }),
    params: { id },
    context: {},
  } as never);

describe("a partner gift's receipt", () => {
  const receipts = [["donor@example.org"], ["donor@example.org"]];
  const recipients = () => send_email.mock.calls.map(([mail]) => mail.to);

  function tribute_notice() {
    expect(recipients()).toEqual([...receipts, ["mary@example.org"]]);
    return send_email.mock.calls[2]![0];
  }

  test("a partner gift with a tribute notification gets the tribute notice checkout gifts get", async () => {
    const { key } = await seed();
    const { id } = await (
      await post(
        key.key,
        body({
          tribute: {
            kind: "memory",
            honoree: "Rose Alvarez",
            notify: { name: "Mary Johnson", email: "mary@example.org" },
          },
        })
      )
    ).json();
    await db()
      .update(donations)
      .set({ status: "settled" })
      .where(eq(donations.id, id));

    expect((await donation_get(id))!.tribute).toEqual({
      full_name: "Rose Alvarez",
      notif: {
        to_email: "mary@example.org",
        to_fullname: "Mary Johnson",
        from_msg: "",
      },
    });
    await handle_don_receipt((await donation_get(id))!);

    const mail = tribute_notice();
    const html = (await render(mail.node)).replaceAll("<!-- -->", "");
    const text = await render(mail.node, { plainText: true });
    expect(html).toContain("50.00 USD in honor of Rose Alvarez");
    expect(text).toMatch(/50\.00 USD\s+in honor of Rose Alvarez/);
    expect(html).not.toContain("A message from");
    expect(text).not.toMatch(/A MESSAGE FROM/i);
  });

  test("a partner gift with tribute.notify.message includes the donor's message with line breaks and plain-text links", async () => {
    const { key } = await seed();
    const { id } = await (
      await post(
        key.key,
        body({
          tribute: {
            kind: "memory",
            honoree: "Rose Alvarez",
            notify: {
              name: "Mary Johnson",
              email: "mary@example.org",
              message: "  She loved this creek.\nhttps://example.org/creek  ",
            },
          },
        })
      )
    ).json();
    await db()
      .update(donations)
      .set({ status: "settled" })
      .where(eq(donations.id, id));

    const don = (await donation_get(id))!;
    expect(don.tribute).toEqual({
      full_name: "Rose Alvarez",
      notif: {
        to_email: "mary@example.org",
        to_fullname: "Mary Johnson",
        from_msg: "She loved this creek.\nhttps://example.org/creek",
      },
    });
    await handle_don_receipt(don);

    const mail = tribute_notice();
    const html = (await render(mail.node)).replaceAll("<!-- -->", "");
    const text = await render(mail.node, { plainText: true });
    expect(html).toContain("A message from Dee");
    expect(html).toMatch(
      /She loved this creek\.<br\s*\/>https:\/\/example\.org\/creek/
    );
    expect(html).not.toContain('href="https://example.org/creek"');
    expect(text).toMatch(
      /A MESSAGE FROM DEE\s+She loved this creek\.\s+https:\/\/example\.org\/creek/
    );
  });

  test("a partner gift with a blank tribute.notify.message omits the message section", async () => {
    const { key } = await seed();
    const { id } = await (
      await post(
        key.key,
        body({
          tribute: {
            kind: "honor",
            honoree: "Rose Alvarez",
            notify: {
              name: "Mary Johnson",
              email: "mary@example.org",
              message: "   \n  ",
            },
          },
        })
      )
    ).json();
    await db()
      .update(donations)
      .set({ status: "settled" })
      .where(eq(donations.id, id));

    const don = (await donation_get(id))!;
    expect(don.tribute?.notif?.from_msg).toBe("");
    await handle_don_receipt(don);

    const mail = tribute_notice();
    const html = (await render(mail.node)).replaceAll("<!-- -->", "");
    const text = await render(mail.node, { plainText: true });
    expect(html).not.toContain("A message from");
    expect(text).not.toMatch(/A MESSAGE FROM/i);
  });

  test("a partner gift with no tribute sends no tribute notice", async () => {
    const { key } = await seed();
    const { id } = await (await post(key.key, body())).json();
    await db()
      .update(donations)
      .set({ status: "settled" })
      .where(eq(donations.id, id));

    await handle_don_receipt((await donation_get(id))!);

    expect(recipients()).toEqual(receipts);
  });
});

describe("GET /api/partner/v1/payments/{id}", () => {
  test.each([
    // the $50 gift less base and sponsorship fees, and less processing unless
    // the donor covered it
    ["the donor covered", { fee_allowance: 1.5, net: 47.8 }],
    ["the nonprofit bore", { fee_allowance: 0, net: 46 }],
  ])(
    "a refunded gift whose processing fee %s states the net and fees its donations page shows",
    async (_, share) => {
      const { key, mine } = await seed();
      const { id } = await (await post(key.key, body())).json();
      await db()
        .update(donations)
        .set({ status: "refunded" })
        .where(eq(donations.id, id));
      await db().insert(donation_settlements).values({
        donation_id: id,
        sttl_id: "ch_1",
        date: "2026-11-01T00:00:00.000Z",
        currency: "USD",
        net: 57.18,
        fee: 2.12,
      });
      await db()
        .insert(dists)
        .values({
          id: `dist-${id}`,
          donation_id: id,
          to_id: mine.id,
          status: "refunded",
          date_created: new Date().toISOString(),
          amount_denom: "USD",
          fee_base: 0.75,
          fee_fsa: 1.45,
          fee_processing: 1.8,
          ...share,
        });

      const { status, net_usd, fees_usd } = await (
        await get(key.key, id)
      ).json();

      expect(status).toBe("refunded");
      const { items } = await npo_donations(mine.id);
      const shown = to_csv_row(items[0]!);
      expect({
        net_usd: Number(net_usd),
        fee_base: Number(fees_usd.base),
        fee_fsa: Number(fees_usd.fiscal_sponsorship),
        fee_processing: Number(fees_usd.processing),
        fee_covered_by_donor: fees_usd.processing_covered_by_donor,
      }).toEqual({
        net_usd: shown.net_usd,
        fee_base: shown.fee_base,
        fee_fsa: shown.fee_fsa,
        fee_processing: shown.fee_processing,
        fee_covered_by_donor: shown.fee_covered_by_donor,
      });
    }
  );
});
