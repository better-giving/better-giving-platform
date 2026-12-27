import { http } from "msw";
import { createRoutesStub, RouterContextProvider } from "react-router";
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
import { render } from "vitest-browser-react";
import {
  donation_donors,
  donation_recipients,
  donations,
} from "$/pg/schema/donation";
import { npos } from "$/pg/schema/npo";
import type { TestDb } from "$/pg/test-utils/pglite";

// --- mocks ---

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

vi.mock("#/.server/auth", async () => {
  const { make_auth_mock } = await import("$/auth/test-utils");
  return { ...make_auth_mock({ user_ctx: true }), auth_mdlwr: vi.fn() };
});

vi.mock("remix-client-cache", () => ({
  CacheRoute: (Component: any) => Component,
  createClientLoaderCache: () => undefined,
}));

// --- imports after mocks ---

import { catch_downloads, first_cells } from "#/__tests__/fixtures/download";
import { mswWorker } from "#/setup-tests-browser";
import { user_ctx } from "$/auth/test-utils";
import { create_test_db } from "$/pg/test-utils/pglite";
import DonationsPage, { loader } from "../../dashboard.donations._index/route";
import DonationsLayout from "../../dashboard.donations/route";
import { loader as export_loader } from "../../dashboard.donations_.export";

// --- setup ---

const TEST_EMAIL = "donor@test.com";

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  await test_db.current!.db.delete(donation_donors);
  await test_db.current!.db.delete(donation_recipients);
  await test_db.current!.db.delete(donations);
  await test_db.current!.db.delete(npos);
});

// --- helpers ---

async function seed_npo() {
  const [row] = await test_db
    .current!.db.insert(npos)
    .values({
      registration_number: "REG001",
      name: "Test NPO",
      endow_designation: "Charity",
      overview_pt: "[]",
      hq_country: "United States",
      published: true,
      active: true,
    })
    .returning();
  return row;
}

async function seed_donation(
  npo_id: number,
  i: number,
  over: Partial<typeof donations.$inferInsert> = {}
) {
  const id = `don-${i.toString().padStart(3, "0")}`;
  // stagger dates so cursor pagination works (oldest last)
  const date = new Date(2025, 0, 1 + i).toISOString();

  await test_db.current!.db.insert(donations).values({
    id,
    upusd: 1,
    status: "settled",
    amount_base: 10 + i,
    amount_tip: 0,
    amount_fee_allowance: 0,
    currency: "USD",
    frequency: "one-time",
    source: "bg-marketplace",
    via: "stripe:card",
    created_at: date,
    updated_at: date,
    ...over,
  });
  await test_db.current!.db.insert(donation_recipients).values({
    donation_id: id,
    npo_id,
    name: "Test NPO",
    type: "npo",
  });
  await test_db.current!.db.insert(donation_donors).values({
    donation_id: id,
    email: TEST_EMAIL,
  });
}

async function render_donations(entry = "/dashboard/donations") {
  const Stub = createRoutesStub([
    {
      // parent layout — has NO loader, just renders filter + Outlet
      path: "/dashboard/donations",
      Component: DonationsLayout,
      children: [
        {
          // _index route — has the loader
          index: true,
          Component: DonationsPage,
          loader,
        },
      ],
      middleware: [
        async ({ context }, next) => {
          context.set(user_ctx, { email: TEST_EMAIL } as any);
          return next();
        },
      ],
    },
  ]);
  return await render(<Stub initialEntries={[entry]} />);
}

// --- tests ---

describe("my donations — pagination", () => {
  it("clicking 'View More' loads and appends page 2 items", async () => {
    const npo = await seed_npo();

    // seed 12 donations — page size is 10, so page 2 has 2 items
    for (let i = 1; i <= 12; i++) {
      await seed_donation(npo.id, i);
    }

    const screen = await render_donations();

    // page 1: newest donations appear first (don-012 .. don-003)
    // wait for table to render
    await expect.element(screen.getByText("Test NPO").first()).toBeVisible();
    await vi.waitFor(() => {
      const rows = screen.getByText("Test NPO").elements();
      expect(rows.length).toBe(10);
    });

    // "View More" button should be present
    const view_more = screen.getByRole("button", { name: /view more/i });
    await expect.element(view_more).toBeInTheDocument();

    // count initial table rows
    await vi.waitFor(() => {
      const initial_rows = screen.getByRole("row").elements();
      // thead row + 10 data rows + tfoot row = 12
      expect(initial_rows.length).toBeGreaterThan(0);
    });
    const initial_data_rows = screen.getByRole("row").elements().length;

    // click "View More"
    await view_more.click();

    // page 2 should load — wait for more rows to appear
    await vi.waitFor(() => {
      const updated_rows = screen.getByRole("row").elements();
      expect(updated_rows.length).toBeGreaterThan(initial_data_rows);
    });
  });

  it("hides 'View More' when all results fit one page", async () => {
    const npo = await seed_npo();
    for (let i = 1; i <= 5; i++) {
      await seed_donation(npo.id, i);
    }

    const screen = await render_donations();

    await expect.element(screen.getByText("Test NPO").first()).toBeVisible();
    await vi.waitFor(() => {
      const rows = screen.getByText("Test NPO").elements();
      expect(rows.length).toBe(5);
    });
    await expect
      .element(screen.getByRole("button", { name: /view more/i }))
      .not.toBeInTheDocument();
  });
});

describe("my donations — the empty table", () => {
  it("an account with nothing in it gets the first-donation treatment", async () => {
    const screen = await render_donations();

    await expect
      .element(screen.getByText("No donations yet"))
      .toBeInTheDocument();
    await expect
      .element(screen.getByRole("link", { name: /browse nonprofits/i }))
      .toBeInTheDocument();
  });

  it("a filter that matched none names the filter and offers no next step", async () => {
    const npo = await seed_npo();
    // seeded settled; the filter below asks for refunded, so the page is empty
    // while the account is not.
    for (let i = 1; i <= 3; i++) {
      await seed_donation(npo.id, i);
    }

    const screen = await render_donations(
      "/dashboard/donations?status=refunded"
    );

    await expect
      .element(screen.getByText("No refunded donations found"))
      .toBeInTheDocument();
    // the first-donation copy would be a lie here — there are three of them.
    await expect
      .element(screen.getByText("No donations yet"))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("link", { name: /browse nonprofits/i }))
      .not.toBeInTheDocument();
  });
});

describe("my donations — Export CSV", () => {
  beforeEach(() => {
    mswWorker.use(
      http.get("*/dashboard/donations/export", ({ request }) => {
        const context = new RouterContextProvider();
        context.set(user_ctx, { email: TEST_EMAIL } as any);
        return export_loader({ context, url: new URL(request.url) } as any);
      })
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("saves every gift, not only the ones the table has loaded", async () => {
    const npo = await seed_npo();
    for (let i = 1; i <= 12; i++) {
      await seed_donation(npo.id, i);
    }
    const files = catch_downloads();

    const screen = await render_donations();
    await vi.waitFor(() =>
      expect(screen.getByText("Test NPO").elements()).toHaveLength(10)
    );
    await screen.getByRole("button", { name: "Export CSV" }).click();

    await vi.waitFor(() => expect(files).toHaveLength(1));
    expect(files[0].name).toBe("my_donations.csv");
    expect(files[0].text.split("\n")[0]).toBe(
      "id,date,status,recipient,recipient id,program,program id,currency,amount,usd value,payment method,frequency"
    );
    expect(first_cells(files[0])).toEqual(
      Array.from(
        { length: 12 },
        (_, i) => `don-${(12 - i).toString().padStart(3, "0")}`
      )
    );
  });

  it("saves only the gifts under the status filter", async () => {
    const npo = await seed_npo();
    await seed_donation(npo.id, 1, { status: "refunded" });
    await seed_donation(npo.id, 2);
    await seed_donation(npo.id, 3, { status: "refunded" });
    const files = catch_downloads();

    const screen = await render_donations(
      "/dashboard/donations?status=refunded"
    );
    await screen.getByRole("button", { name: "Export CSV" }).click();

    await vi.waitFor(() => expect(files).toHaveLength(1));
    expect(first_cells(files[0])).toEqual(["don-003", "don-001"]);
  });

  it("an account with no gifts gets the header row alone", async () => {
    const files = catch_downloads();

    const screen = await render_donations();
    await screen.getByRole("button", { name: "Export CSV" }).click();

    await vi.waitFor(() => expect(files).toHaveLength(1));
    expect(files[0].text).toMatch(/^id,date,status,[^\n]*$/);
  });
});
