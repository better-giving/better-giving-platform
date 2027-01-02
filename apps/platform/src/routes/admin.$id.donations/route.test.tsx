import { eq } from "drizzle-orm";
import { http } from "msw";
import { createRoutesStub, RouterContextProvider } from "react-router";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
  vi,
} from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";
import type { TestDb } from "$/pg/test-utils/pglite";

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
vi.mock("#/.server/auth", async () =>
  (await import("$/auth/test-utils")).make_auth_mock({ middleware: true })
);
vi.mock("remix-client-cache", () => ({
  CacheRoute: (Component: any) => Component,
  createClientLoaderCache: () => undefined,
}));

import { bitcoin_arrival } from "#/__tests__/fixtures/bitcoin-arrival";
import { type_digits } from "#/__tests__/fixtures/date-segments";
import { catch_downloads, csv_of } from "#/__tests__/fixtures/download";
import { mswWorker } from "#/setup-tests-browser";
import { seed_npo } from "$/__tests__/fixtures/funds";
import { admin_ctx, user_ctx } from "$/auth/test-utils";
import { dists } from "$/pg/schema/dist";
import {
  donation_donors,
  donation_recipients,
  donations,
} from "$/pg/schema/donation";
import { forms } from "$/pg/schema/form";
import { npos } from "$/pg/schema/npo";
import { partner_payments } from "$/pg/schema/partner";
import { create_test_db } from "$/pg/test-utils/pglite";
import { loader as export_loader } from "../admin.$id.donations_.export";
import DonorDetail, {
  loader as detail_loader,
} from "../admin.$id.donors_.$email/route";
import DonorDonations, {
  loader as donor_loader,
} from "../dashboard.donations._index/route";
import { loader as staff_loader } from "../platform.donations/api";
import DonationsPage, { loader } from "./route";

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  const db = test_db.current!.db;
  await db.delete(partner_payments);
  await db.delete(donation_recipients);
  await db.delete(dists);
  await db.delete(donation_donors);
  await db.delete(donations);
  await db.delete(forms);
  await db.delete(npos);
});

afterEach(async () => {
  await cleanup();
});

test("Export CSV saves every gift, not only the ones the table has loaded", async () => {
  const db = test_db.current!.db;
  const npo = (await seed_npo(db, { registration_number: "EIN-EXPORT" }))!;
  const nums = Array.from({ length: 12 }, (_, i) => i + 1);
  await db.insert(donations).values(
    nums.map((i) => ({
      id: `don-${i}`,
      upusd: 1,
      status: "settled" as const,
      amount_base: 10,
      amount_tip: 0,
      amount_fee_allowance: 0,
      currency: "USD",
      frequency: "one-time",
      source: "bg-marketplace",
      via: "stripe:card",
    }))
  );
  await db.insert(donation_donors).values(
    nums.map((i) => ({
      donation_id: `don-${i}`,
      email: `donor${i}@test.com`,
    }))
  );
  await db.insert(dists).values(
    nums.map((i) => ({
      id: `dist-${i}`,
      donation_id: `don-${i}`,
      to_id: npo.id,
      status: "settled" as const,
      date_created: new Date(Date.UTC(2026, 0, i)).toISOString(),
      amount: 10,
      amount_usd: 10,
      amount_denom: "USD",
      net: 9,
    }))
  );
  // the newest gift fills every column, no two alike
  await db.insert(forms).values({
    id: "form-1",
    owner_npo_id: npo.id,
    name: "Spring form",
    tag: "spring",
  });
  await db
    .update(donations)
    .set({
      source: "bg-widget",
      form_id: "form-1",
      program_id: "prog-1",
      program_name: "Clean water",
    })
    .where(eq(donations.id, "don-12"));
  await db
    .update(donation_donors)
    .set({
      name: "Ana Cruz",
      company_name: "Cruz Bakery",
      addr: {
        street: "1 Main St",
        city: "Austin",
        state: "TX",
        zip_code: "78701",
        country: "United States",
      },
    })
    .where(eq(donation_donors.donation_id, "don-12"));
  await db
    .update(dists)
    .set({ amount: 20, amount_usd: 25, amount_denom: "GBP", net: 24 })
    .where(eq(dists.id, "dist-12"));
  mswWorker.use(
    http.get("*/admin/:id/donations/export", ({ request, params }) => {
      const context = new RouterContextProvider();
      context.set(admin_ctx, Number(params.id));
      return export_loader({ context, url: new URL(request.url) } as any);
    })
  );
  const files = catch_downloads();

  const Stub = createRoutesStub([
    {
      path: "/admin/:id/donations",
      Component: DonationsPage,
      loader: loader as any,
      middleware: [
        async ({ context }, next) => {
          context.set(admin_ctx, npo.id);
          return next();
        },
      ],
    },
  ]);
  const screen = await render(
    <Stub initialEntries={[`/admin/${npo.id}/donations`]} />
  );
  // the table opens on 10 gifts, so the oldest two are off it
  await expect.element(screen.getByText("donor3@test.com")).toBeVisible();
  expect(screen.getByText("donor2@test.com").query()).toBeNull();

  await screen.getByRole("button", { name: "Export CSV" }).click();
  await screen.getByRole("button", { name: "Export", exact: true }).click();

  await vi.waitFor(() => expect(files).toHaveLength(1));
  expect(files[0].name).toBe("received_donations.csv");
  const { header, rows, ids } = csv_of(files[0]);
  expect(header).toBe(
    "id,date,currency,amount,usd_value,net_usd,program,payment method,frequency,donation origin,form id,form tag,donor name,donor company,donor email,street,city,state,zip code,country"
  );
  expect(rows[0]).toBe(
    "dist-12,2026-01-12T00:00:00.000Z,GBP,20,25,24,Clean water,Card,one-time,Donation Form,form-1,spring,Ana Cruz,Cruz Bakery,donor12@test.com,1 Main St,Austin,TX,78701,United States"
  );
  expect(ids).toEqual(nums.map((i) => `dist-${i}`).reverse());

  // a range narrows the file, and its dates go as typed
  await screen.getByRole("button", { name: "Export CSV" }).click();
  await expect
    .element(screen.getByRole("spinbutton", { name: /month/i }).first())
    .toHaveFocus();
  await type_digits("0110202601112026");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(files).toHaveLength(2));
  expect(csv_of(files[1]).ids).toEqual(["dist-11", "dist-10"]);

  // the rest of the table follows its first page, each gift once
  await screen.getByRole("button", { name: /view more/i }).click();
  await expect.element(screen.getByText("donor2@test.com")).toBeVisible();
  for (const i of nums) {
    expect(
      screen.getByText(`donor${i}@test.com`, { exact: true }).elements()
    ).toHaveLength(1);
  }
});

test("paginates and exports donations sharing the same timestamp in matching order", async () => {
  const db = test_db.current!.db;
  const npo = (await seed_npo(db, { registration_number: "EIN-TIE" }))!;
  const same_date = "2026-06-15T12:00:00.000Z";
  const insert_order = [5, 11, 2, 9, 1, 12, 4, 8, 3, 10, 6, 7];
  const expected_order = [9, 8, 7, 6, 5, 4, 3, 2, 12, 11, 10, 1];
  const expected_ids = expected_order.map((i) => `dist-${i}`);

  await db.insert(donations).values(
    insert_order.map((i) => ({
      id: `don-${i}`,
      upusd: 1,
      status: "settled" as const,
      amount_base: 10,
      amount_tip: 0,
      amount_fee_allowance: 0,
      currency: "USD",
      frequency: "one-time",
      source: "bg-marketplace",
      via: "stripe:card",
    }))
  );
  await db.insert(donation_donors).values(
    insert_order.map((i) => ({
      donation_id: `don-${i}`,
      email: `same${i}@test.com`,
    }))
  );
  await db.insert(dists).values(
    insert_order.map((i) => ({
      id: `dist-${i}`,
      donation_id: `don-${i}`,
      to_id: npo.id,
      status: "settled" as const,
      date_created: same_date,
      amount: 10,
      amount_usd: 10,
      amount_denom: "USD",
      net: 9,
    }))
  );
  mswWorker.use(
    http.get("*/admin/:id/donations/export", ({ request, params }) => {
      const context = new RouterContextProvider();
      context.set(admin_ctx, Number(params.id));
      return export_loader({ context, url: new URL(request.url) } as any);
    })
  );
  const files = catch_downloads();

  const Stub = createRoutesStub([
    {
      path: "/admin/:id/donations",
      Component: DonationsPage,
      loader: loader as any,
      middleware: [
        async ({ context }, next) => {
          context.set(admin_ctx, npo.id);
          return next();
        },
      ],
    },
  ]);
  const screen = await render(
    <Stub initialEntries={[`/admin/${npo.id}/donations`]} />
  );

  await vi.waitFor(() =>
    expect(screen.getByText(/same\d+@test\.com/).elements()).toHaveLength(10)
  );
  expect(
    screen.getByText("same10@test.com", { exact: true }).query()
  ).toBeNull();
  expect(
    screen.getByText("same1@test.com", { exact: true }).query()
  ).toBeNull();

  const view_more = screen.getByRole("button", { name: /view more/i });
  await expect.element(view_more).toBeInTheDocument();
  await view_more.click();

  await expect.element(view_more).not.toBeInTheDocument();
  await vi.waitFor(() =>
    expect(screen.getByText(/same\d+@test\.com/).elements()).toHaveLength(12)
  );
  for (const i of expected_order) {
    expect(
      screen.getByText(`same${i}@test.com`, { exact: true }).elements()
    ).toHaveLength(1);
  }
  const table_ids = screen
    .getByText(/same\d+@test\.com/)
    .elements()
    .map((el) => el.textContent?.replace(/^same(\d+)@test\.com$/, "dist-$1"));
  expect(table_ids).toEqual(expected_ids);

  await screen.getByRole("button", { name: "Export CSV" }).click();
  await screen.getByRole("button", { name: "Export", exact: true }).click();
  await vi.waitFor(() => expect(files).toHaveLength(1));
  expect(csv_of(files[0]).ids).toEqual(table_ids);
});

test.each([
  {
    ...bitcoin_arrival,
    printed: "BTC0.00019992$10.04",
    admin_printed: "BTC0.00019992$9.72",
    printed_tip: "+$1.51",
    printed_fee: "$0.12",
    lifetime: "$10",
  },
  {
    currency: "JPY",
    base: 1000,
    tip: 150,
    fee: 35,
    upusd: 1 / 0.00674,
    amount: {
      gift: 1000,
      gift_fee_cover: 30,
      contribution: 150,
      contribution_fee_cover: 5,
    },
    // the gift takes the extra cent left after rounding the tip and both fees
    printed: "JPY1000$6.75",
    admin_printed: "JPY1000$6.42",
    printed_tip: "+$1.01",
    printed_fee: "$0.23",
    lifetime: "$7",
  },
  {
    currency: "JPY",
    base: 10000,
    tip: 150,
    fee: 0,
    upusd: 1 / 0.0065496,
    amount: {
      gift: 10000,
      gift_fee_cover: 0,
      contribution: 150,
      contribution_fee_cover: 0,
    },
    // the lifetime total rounds $65.496 directly to whole dollars
    printed: "JPY10000$65.50",
    admin_printed: "JPY10000$65.17",
    printed_tip: "+$0.98",
    printed_fee: null,
    lifetime: "$65",
  },
  {
    currency: "BTC",
    base: (0.00023238 * 10) / 11.5,
    tip: (0.00023238 * 1.5) / 11.5,
    fee: 0,
    upusd: 0.00023238 / 11.5,
    amount: {
      gift: 1000,
      gift_fee_cover: 0,
      contribution: 150,
      contribution_fee_cover: 0,
    },
    printed: "BTC0.00020206$10.00",
    admin_printed: "BTC0.00020206$9.68",
    printed_tip: "+$1.50",
    printed_fee: null,
    lifetime: "$10",
  },
  {
    currency: "BTC",
    base: 0.00020012,
    tip: 0.00003012,
    fee: 0.00000232,
    upusd: 0.00002,
    amount: null,
    // fee coverage is the $0.11 left on the $10.12 receipt after the $10.01 gift
    printed: "BTC0.00020012$10.01",
    admin_printed: "BTC0.00020012$9.68",
    printed_tip: "+$1.51",
    printed_fee: "$0.11",
    lifetime: "$10",
  },
])(
  "the $currency gift of $base matches the receipt in the donor list and uses settled gross USD with receipt coin quantities in nonprofit lists",
  async (payment) => {
    const {
      currency,
      base,
      tip,
      fee,
      upusd,
      amount,
      printed,
      admin_printed,
      printed_tip,
      printed_fee,
      lifetime,
    } = payment;
    const db = test_db.current!.db;
    const npo = (await seed_npo(db, { registration_number: "EIN-LIST" }))!;
    const donation_id = amount ? "hosted" : "direct";
    const email = "gift@example.org";
    const crypto = currency === "BTC";
    await db.insert(donations).values({
      id: donation_id,
      upusd,
      status: "settled",
      amount_base: base,
      amount_tip: tip,
      amount_fee_allowance: fee,
      currency,
      frequency: "one-time",
      source: amount ? "partner-api" : "bg-marketplace",
      via: crypto ? "crypto:btc" : "stripe:card",
    });
    await db.insert(donation_donors).values({ donation_id, email });
    if (amount)
      await db.insert(partner_payments).values({
        npo_id: npo.id,
        donation_id,
        gift_id: "gift-list",
        fingerprint: "fp",
        method: crypto ? "crypto" : "card",
        currency: crypto ? "USD" : currency,
        amount: "quote" in payment ? payment.quote : amount,
        arrival: crypto
          ? {
              coin: "BTC",
              coin_amount: "0.00023238",
              valued_by: "arrival_rate",
              repeat_of: null,
              amount,
            }
          : null,
        attribution: {
          form: { id: "spring", name: "Spring" },
          contribution_offered: true,
          deployment_origin: "https://partner.example",
        },
      });
    await db.insert(donation_recipients).values({
      donation_id,
      npo_id: npo.id,
      name: npo.name,
      type: "npo",
    });
    const Dashboard = createRoutesStub([
      {
        path: "/dashboard/donations",
        Component: DonorDonations,
        loader: donor_loader,
        middleware: [
          async ({ context }, next) => {
            context.set(user_ctx, { email });
            return next();
          },
        ],
      },
    ]);
    const dashboard = await render(
      <Dashboard initialEntries={["/dashboard/donations"]} />
    );
    await expect
      .element(dashboard.getByRole("row", { name: new RegExp(currency) }))
      .toMatchTextContent(printed);
    await cleanup();
    await db.insert(dists).values({
      id: `dist-${donation_id}`,
      donation_id,
      to_id: npo.id,
      status: "settled",
      date_created: "2026-12-26T14:48:00.000Z",
      amount: base,
      amount_usd: base / upusd,
      amount_denom: currency,
      net: base / upusd - 0.32,
    });
    const Stub = createRoutesStub([
      {
        path: "/admin/:id/donations",
        Component: DonationsPage,
        loader: loader as any,
        middleware: [
          async ({ context }, next) => {
            context.set(admin_ctx, npo.id);
            return next();
          },
        ],
      },
    ]);
    const screen = await render(
      <Stub initialEntries={[`/admin/${npo.id}/donations`]} />
    );
    await expect
      .element(screen.getByRole("row", { name: /gift@example\.org/ }))
      .toMatchTextContent(admin_printed);
    await cleanup();
    const Detail = createRoutesStub([
      {
        path: "/admin/:id/donors/:email",
        Component: DonorDetail,
        loader: (args) =>
          detail_loader(args as Parameters<typeof detail_loader>[0]),
        middleware: [
          async ({ context }, next) => {
            context.set(admin_ctx, npo.id);
            return next();
          },
        ],
      },
    ]);
    const detail = await render(
      <Detail initialEntries={[`/admin/${npo.id}/donors/${email}`]} />
    );
    const gift = detail.getByRole("row", { name: new RegExp(currency) });
    await expect.element(gift).toMatchTextContent(admin_printed);
    await expect.element(gift).toMatchTextContent(printed_tip);
    await expect
      .element(detail.getByText(lifetime, { exact: true }))
      .toBeVisible();
    if (printed_fee)
      await expect
        .element(gift.getByText(printed_fee, { exact: true }))
        .toBeVisible();
  }
);

test.each(["processor", "staff"])(
  "the staff payments list matches the Bitcoin split at checkout after %s settlement",
  async (settled_by) => {
    const db = test_db.current!.db;
    const npo = (await seed_npo(db, { registration_number: "EIN-BITCOIN" }))!;
    const donation_id = "bitcoin";
    await db.insert(donations).values({
      id: donation_id,
      upusd: 0.0000202425,
      status: "settled",
      amount_base: 0.000199992543554007,
      amount_tip: 0.000029958397212544,
      amount_fee_allowance: 0.000002429059233449,
      currency: "BTC",
      frequency: "one-time",
      source: "partner-api",
      via: "crypto:btc",
    });
    const amount = {
      gift: 988,
      gift_fee_cover: 10,
      contribution: 148,
      contribution_fee_cover: 2,
    };
    await db.insert(partner_payments).values({
      npo_id: npo.id,
      donation_id,
      gift_id: "gift-bitcoin",
      fingerprint: "fp",
      method: "crypto",
      currency: "USD",
      amount,
      arrival:
        settled_by === "staff"
          ? null
          : {
              coin: "BTC",
              coin_amount: "0.00023238",
              valued_by: "arrival_rate",
              repeat_of: null,
              amount,
            },
      attribution: {
        form: { id: "spring", name: "Spring" },
        contribution_offered: true,
        deployment_origin: "https://partner.example",
      },
    });
    const page = await staff_loader({
      url: new URL("https://example.org/platform/donations"),
    } as any);
    expect(page.items).toMatchObject([
      {
        donation_id,
        amount_base: 0.00019999,
        amount_tip: 0.00002995,
        amount_fee_allowance: 0.00000244,
      },
    ]);
  }
);

test.each([
  { tip: 0.000033335, fee: 0, printed_tip: 0.00003333, printed_fee: 0 },
  { tip: 0, fee: 0.000033335, printed_tip: 0, printed_fee: 0.00003333 },
])(
  "the staff row keeps a direct Bitcoin payment at 20,001 satoshis with tip $tip and fee $fee",
  async ({ tip, fee, printed_tip, printed_fee }) => {
    const db = test_db.current!.db;
    await db.insert(donations).values({
      id: "direct",
      upusd: 0.00002,
      status: "settled",
      amount_base: 0.000166675,
      amount_tip: tip,
      amount_fee_allowance: fee,
      currency: "BTC",
      frequency: "one-time",
      source: "bg-marketplace",
      via: "crypto:btc",
    });
    const page = await staff_loader({
      url: new URL("https://example.org/platform/donations"),
    } as Parameters<typeof staff_loader>[0]);
    expect(page.items).toMatchObject([
      {
        donation_id: "direct",
        amount_base: 0.00016668,
        amount_tip: printed_tip,
        amount_fee_allowance: printed_fee,
      },
    ]);
  }
);
