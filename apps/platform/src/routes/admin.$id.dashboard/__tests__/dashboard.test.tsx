import { format } from "date-fns";
import { createRoutesStub, Outlet } from "react-router";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { page } from "vitest/browser";
import type { IComposition } from "@/nav/interfaces";
import { user } from "$/pg/schema/auth";
import { bal_txs } from "$/pg/schema/bal-tx";
import { banking_apps } from "$/pg/schema/banking";
import { nav_holders, nav_log_positions, nav_logs } from "$/pg/schema/nav";
import { npos } from "$/pg/schema/npo";
import { payouts, settlements } from "$/pg/schema/payout";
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

vi.mock("#/.server/auth", async () =>
  (await import("$/auth/test-utils")).make_auth_mock()
);

vi.mock("#/.server/toast", async () => {
  const { redirect } = await import("react-router");
  return {
    redirectWithSuccess: vi.fn((url: string) => redirect(url)),
    dataWithSuccess: vi.fn((_d: unknown, msg: string) => ({ toast: msg })),
    dataWithError: vi.fn((_d: unknown, msg: string) => ({ error: msg })),
  };
});

// no clientLoader in these stubs, so there is no cache entry for `invalidate` to drop
vi.mock("remix-client-cache", async () => {
  const { createElement } = await import("react");
  return {
    CacheRoute: (Component: any) => (props: any) =>
      createElement(Component, { ...props, invalidate: async () => {} }),
    createClientLoaderCache: () => undefined,
  };
});

vi.mock("swr/immutable", () => ({
  default: () => ({ data: { points: [], total_return: 0 } }),
}));

// --- imports after mocks ---

import type { LoaderData } from "#/pages/admin/types";
import { action as verdict_action } from "#/pages/platform-admin/redeem-requests/api";
import TransferPage, {
  action as transfer_action,
  loader as transfer_loader,
} from "#/routes/admin.$id.dashboard.transfer/route";
import WithdrawPage, {
  action as withdraw_action,
  loader as withdraw_loader,
} from "#/routes/admin.$id.dashboard.withdraw/route";
import InvTransferPage, {
  action as inv_transfer_action,
  loader as inv_transfer_loader,
} from "#/routes/admin.$id.investments.transfer/route";
import InvWithdrawPage, {
  action as inv_withdraw_action,
  loader as inv_withdraw_loader,
} from "#/routes/admin.$id.investments.withdraw/route";
import { loader as inv_loader } from "#/routes/admin.$id.investments/api";
import InvestmentsPage from "#/routes/admin.$id.investments/route";
import VerdictApprove from "#/routes/platform.redeem-requests.$tx_id.approve/route";
import VerdictReject from "#/routes/platform.redeem-requests.$tx_id.reject/route";
import { loader as redeem_loader } from "#/routes/platform.redeem-requests/api";
import RedeemRequestsPage from "#/routes/platform.redeem-requests/route";
import { admin_ctx } from "$/auth/test-utils";
import { create_test_db } from "$/pg/test-utils/pglite";
import {
  endowUpdateAction as dashboard_action,
  loader as dashboard_loader,
} from "../api";
import { AwaitingNotice } from "../loaded";
import DashboardPage from "../route";

// --- setup ---

const NPO_SEED: Omit<typeof npos.$inferInsert, "id"> = {
  registration_number: "EIN-DASH",
  name: "Admin Test NPO",
  endow_designation: "Charity",
  overview_pt: "[]",
  hq_country: "United States",
  published: false,
  active: true,
};

const DASH_USER = "dash-user";

beforeAll(async () => {
  test_db.current = await create_test_db();
  await test_db.current.db.insert(user).values({
    id: DASH_USER,
    name: "Dash User",
    email: "dash-user@test.com",
    emailVerified: false,
    createdAt: new Date(),
    updatedAt: new Date(),
    first_name: "Dash",
    last_name: "User",
  });
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  await cleanup();
  await test_db.current!.db.delete(nav_holders);
  await test_db.current!.db.delete(nav_logs);
  await test_db.current!.db.delete(bal_txs);
  await test_db.current!.db.delete(payouts);
  await test_db.current!.db.delete(settlements);
  await test_db.current!.db.delete(banking_apps);
  await test_db.current!.db.delete(npos);
});

// --- helpers ---

async function seed_npo(
  overrides: Partial<Omit<typeof npos.$inferInsert, "id">> = {}
) {
  const [row] = await test_db
    .current!.db.insert(npos)
    .values({ ...NPO_SEED, ...overrides })
    .returning();
  return row;
}

async function seed_nav_log(opts: {
  price: number;
  units: number;
  value: number;
  holders?: Record<number, number>;
  composition?: IComposition;
}) {
  const now = new Date().toISOString();
  const composition: IComposition = opts.composition ?? {
    CASH: {
      id: "CASH",
      qty: opts.value,
      price_date: now,
      price: 1,
      value: opts.value,
    },
  };
  const positions = Object.values(composition);
  await test_db.current!.db.transaction(async (tx) => {
    await tx.insert(nav_logs).values({
      date: now,
      reason: "test",
      units: opts.units,
      price: opts.price,
      price_updated: now,
    });
    if (positions.length) {
      await tx.insert(nav_log_positions).values(
        positions.map((p) => ({
          date: now,
          ticker: p.id,
          qty: p.qty,
          price: p.price,
          value: p.qty * p.price,
          price_date: p.price_date,
        }))
      );
    }
    if (opts.holders) {
      await tx.insert(nav_holders).values(
        Object.entries(opts.holders).map(([npo_id, units]) => ({
          date: now,
          npo_id: Number(npo_id),
          units,
        }))
      );
    }
  });
}

function make_admin_data(npo_id: number): LoaderData {
  return {
    id: npo_id,
    user: { email: "test@test.com", sub: "sub-1" } as any,
    endow: {
      logo: null,
      name: "Admin Test NPO",
      allocation: null,
      payout_minimum: undefined as any,
    },
  };
}

const admin_mdlwr = (npo_id: number) => [
  async ({ context }: any, next: any) => {
    context.set(admin_ctx, npo_id);
    return next();
  },
];

// --- render helpers ---

async function render_dashboard_with_transfer(npo_id: number) {
  const mdlwr = admin_mdlwr(npo_id);
  const Stub = createRoutesStub([
    {
      id: "admin",
      path: "/admin/:id",
      Component: () => <Outlet />,
      HydrateFallback: () => null,
      loader: () => make_admin_data(npo_id),
      children: [
        {
          id: "dashboard",
          path: "dashboard",
          Component: DashboardPage,
          loader: dashboard_loader as any,
          action: dashboard_action,
          middleware: mdlwr,
          children: [
            {
              path: "transfer",
              Component: TransferPage,
              loader: transfer_loader as any,
              action: transfer_action,
              middleware: mdlwr,
            },
          ],
        },
      ],
    },
  ]);
  return await render(<Stub initialEntries={[`/admin/${npo_id}/dashboard`]} />);
}

async function render_dashboard_with_withdraw(npo_id: number) {
  const mdlwr = admin_mdlwr(npo_id);
  const Stub = createRoutesStub([
    {
      id: "admin",
      path: "/admin/:id",
      Component: () => <Outlet />,
      HydrateFallback: () => null,
      loader: () => make_admin_data(npo_id),
      children: [
        {
          id: "dashboard",
          path: "dashboard",
          Component: DashboardPage,
          loader: dashboard_loader as any,
          action: dashboard_action,
          middleware: mdlwr,
          children: [
            {
              path: "withdraw",
              Component: WithdrawPage,
              loader: withdraw_loader as any,
              action: withdraw_action,
              middleware: mdlwr,
            },
          ],
        },
        {
          path: "investments",
          Component: () => <div data-testid="investments-redirect" />,
        },
      ],
    },
  ]);
  return await render(<Stub initialEntries={[`/admin/${npo_id}/dashboard`]} />);
}

async function render_dashboard(npo_id: number) {
  const Stub = createRoutesStub([
    {
      // the layout's own id, so the page reads its data as the app does
      id: "routes/admin.$id",
      path: "/admin/:id",
      Component: () => <Outlet />,
      HydrateFallback: () => null,
      loader: () => make_admin_data(npo_id),
      children: [
        {
          id: "dashboard",
          path: "dashboard",
          Component: DashboardPage,
          loader: dashboard_loader as any,
          action: dashboard_action,
          middleware: admin_mdlwr(npo_id),
        },
      ],
    },
  ]);
  return await render(<Stub initialEntries={[`/admin/${npo_id}/dashboard`]} />);
}

async function render_investments(npo_id: number) {
  const Stub = createRoutesStub([
    {
      path: "/admin/:id/investments",
      Component: InvestmentsPage,
      HydrateFallback: () => null,
      loader: inv_loader as any,
      middleware: admin_mdlwr(npo_id),
    },
  ]);
  return await render(
    <Stub initialEntries={[`/admin/${npo_id}/investments`]} />
  );
}

async function render_investments_with_withdraw(npo_id: number) {
  const mdlwr = admin_mdlwr(npo_id);
  const Stub = createRoutesStub([
    {
      path: "/admin/:id",
      HydrateFallback: () => null,
      children: [
        {
          path: "investments",
          Component: InvestmentsPage,
          loader: inv_loader as any,
          middleware: mdlwr,
          children: [
            {
              path: "withdraw",
              Component: InvWithdrawPage,
              loader: inv_withdraw_loader as any,
              action: inv_withdraw_action,
              middleware: mdlwr,
            },
          ],
        },
      ],
    },
  ]);
  return await render(
    <Stub initialEntries={[`/admin/${npo_id}/investments`]} />
  );
}

async function render_investments_with_transfer(npo_id: number) {
  const mdlwr = admin_mdlwr(npo_id);
  const Stub = createRoutesStub([
    {
      path: "/admin/:id",
      HydrateFallback: () => null,
      children: [
        {
          path: "investments",
          Component: InvestmentsPage,
          loader: inv_loader as any,
          middleware: mdlwr,
          children: [
            {
              path: "transfer",
              Component: InvTransferPage,
              loader: inv_transfer_loader as any,
              action: inv_transfer_action,
              middleware: mdlwr,
            },
          ],
        },
        {
          path: "savings",
          Component: () => <div data-testid="savings-redirect" />,
        },
      ],
    },
  ]);
  return await render(
    <Stub initialEntries={[`/admin/${npo_id}/investments`]} />
  );
}

async function render_redeem_requests() {
  const Stub = createRoutesStub([
    {
      path: "/platform/redeem-requests",
      Component: RedeemRequestsPage,
      HydrateFallback: () => null,
      loader: redeem_loader as any,
      children: [
        {
          path: ":tx_id/approve",
          Component: VerdictApprove,
          action: verdict_action,
        },
        {
          path: ":tx_id/reject",
          Component: VerdictReject,
          action: verdict_action,
        },
      ],
    },
  ]);
  return await render(<Stub initialEntries={["/platform/redeem-requests"]} />);
}

// --- tests ---

describe("dashboard — transfer savings → investments", () => {
  it("user sees dashboard, transfers savings, balances update on both pages", async () => {
    const npo = await seed_npo({ liq: 1000, lock_units: 0 });
    await seed_nav_log({ price: 1, units: 0, value: 0 });

    let screen = await render_dashboard_with_transfer(npo.id);

    // dashboard structure renders
    await expect
      .element(
        screen.getByRole("heading", {
          level: 1,
          name: "Dashboard",
          exact: true,
        })
      )
      .toBeInTheDocument();
    await expect
      .element(screen.getByText("Savings", { exact: true }))
      .toBeInTheDocument();
    await expect.element(screen.getByText("Investments")).toBeInTheDocument();
    await expect
      .element(screen.getByRole("link", { name: /deposit/i }))
      .toBeInTheDocument();
    await expect
      .element(screen.getByRole("link", { name: /withdraw/i }))
      .toBeInTheDocument();
    await expect
      .element(screen.getByRole("link", { name: /transfer/i }))
      .toBeInTheDocument();

    // initial balances: savings $1,000, investments $0
    await expect.element(screen.getByText("$1,000.00")).toBeInTheDocument();
    await expect.element(screen.getByText("$0.00")).toBeInTheDocument();

    // no activity yet
    await expect
      .element(screen.getByText(/no grant items/i))
      .toBeInTheDocument();
    await expect
      .element(screen.getByText(/no payout records/i))
      .toBeInTheDocument();

    // user clicks Transfer
    await screen.getByRole("link", { name: /transfer/i }).click();

    await expect
      .element(screen.getByRole("heading", { name: /transfer/i }))
      .toBeInTheDocument();

    // fill amount and submit
    await screen.getByLabelText(/amount/i).fill("500");
    await expect
      .element(screen.getByRole("button", { name: /submit/i }))
      .toBeEnabled();
    // the dialog overlay intercepts pointer events; use native DOM click
    (
      screen.getByRole("button", { name: /submit/i }).element() as HTMLElement
    ).click();

    // dashboard reloads — savings decreased, investments increased
    await vi.waitFor(() =>
      expect(
        screen.getByText("$500.00", { exact: true }).elements()
      ).toHaveLength(2)
    );

    // cross-page: investments page shows the transfer tx
    await cleanup();
    screen = await render_investments(npo.id);

    await expect
      .element(screen.getByText(/transfer from savings/i))
      .toBeInTheDocument();
    await expect.element(screen.getByText(/final/i)).toBeInTheDocument();
  });
});

describe("dashboard — withdraw dialog", () => {
  it("opens withdraw dialog with account options", async () => {
    const npo = await seed_npo({ liq: 200, lock_units: 100 });
    await seed_nav_log({ price: 10, units: 100, value: 1000 });

    const screen = await render_dashboard_with_withdraw(npo.id);

    await expect
      .element(screen.getByText("$1,000.00", { exact: true }))
      .toBeInTheDocument();

    // click Withdraw link opens dialog
    await screen.getByRole("link", { name: /withdraw/i }).click();

    await expect
      .element(screen.getByRole("heading", { name: /withdraw/i }))
      .toBeInTheDocument();

    // shows amount field and submit button
    await expect.element(screen.getByLabelText(/amount/i)).toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: /submit/i }))
      .toBeDisabled();
  });
});

describe("investments — withdraw creates pending request", () => {
  it("user sees balance, withdraws, sees pending Grant tx", async () => {
    const npo = await seed_npo({ lock_units: 100 });
    await seed_nav_log({
      price: 10,
      units: 100,
      value: 1000,
      holders: { [npo.id]: 100 },
    });

    const screen = await render_investments_with_withdraw(npo.id);

    // page structure
    await expect
      .element(screen.getByRole("heading", { name: /investments/i }))
      .toBeInTheDocument();
    await expect
      .element(screen.getByRole("heading", { name: /transactions/i }))
      .toBeInTheDocument();
    await expect
      .element(screen.getByRole("link", { name: /deposit/i }))
      .toBeInTheDocument();
    await expect
      .element(screen.getByRole("link", { name: /withdraw/i }))
      .toBeInTheDocument();
    await expect
      .element(screen.getByRole("link", { name: /transfer/i }))
      .toBeInTheDocument();

    // computed balance: 100 units × $10 = $1,000
    await expect.element(screen.getByText(/\$1,000/)).toBeInTheDocument();

    // click Withdraw link
    await screen.getByRole("link", { name: /withdraw/i }).click();

    // dialog appears with preset source = Investments
    await expect
      .element(screen.getByRole("heading", { name: /withdraw/i }))
      .toBeInTheDocument();

    // fill amount
    await screen.getByLabelText(/amount/i).fill("300");

    // submit
    (
      screen.getByRole("button", { name: /submit/i }).element() as HTMLElement
    ).click();

    // after redirect, investments reloads — pending tx appears
    await expect.element(screen.getByText(/pending/i)).toBeInTheDocument();
    await expect.element(screen.getByText(/grant/i)).toBeInTheDocument();
    await expect.element(screen.getByText(/\$300/)).toBeInTheDocument();
  });
});

describe("investments — transfer to savings", () => {
  it("creates pending transfer, dashboard savings unchanged", async () => {
    const npo = await seed_npo({ lock_units: 100, liq: 0 });
    await seed_nav_log({
      price: 10,
      units: 100,
      value: 1000,
      holders: { [npo.id]: 100 },
    });

    let screen = await render_investments_with_transfer(npo.id);

    await expect.element(screen.getByText(/\$1,000/)).toBeInTheDocument();

    // click Transfer
    await screen.getByRole("link", { name: /transfer/i }).click();

    // dialog: "Transfer to Savings" (from="lock")
    await expect
      .element(screen.getByRole("heading", { name: /transfer/i }))
      .toBeInTheDocument();

    // fill amount
    await screen.getByLabelText(/amount/i).fill("200");

    // submit
    (
      screen.getByRole("button", { name: /submit/i }).element() as HTMLElement
    ).click();

    // lock→liq transfer is pending, investments reloads
    await expect.element(screen.getByText(/pending/i)).toBeInTheDocument();
    await expect
      .element(screen.getByText(/transfer to savings/i))
      .toBeInTheDocument();

    // cross-page: dashboard still shows savings $0 (pending, not approved)
    await cleanup();
    screen = await render_dashboard(npo.id);

    await expect.element(screen.getByText("$0.00")).toBeInTheDocument();
  });
});

describe("cross-page — platform admin approves redemption", () => {
  it("full flow: withdraw → admin sees → approves → user sees final + payout", async () => {
    const npo = await seed_npo({ lock_units: 100, liq: 500 });
    await seed_nav_log({
      price: 10,
      units: 100,
      value: 1000,
      holders: { [npo.id]: 100 },
    });

    // step 1: user withdraws $300 from investments
    let screen = await render_investments_with_withdraw(npo.id);

    await expect.element(screen.getByText(/\$1,000/)).toBeInTheDocument();
    await screen.getByRole("link", { name: /withdraw/i }).click();
    await expect
      .element(screen.getByRole("heading", { name: /withdraw/i }))
      .toBeVisible();
    await screen.getByLabelText(/amount/i).fill("300");
    (
      screen.getByRole("button", { name: /submit/i }).element() as HTMLElement
    ).click();

    // pending tx appears
    await expect.element(screen.getByText(/pending/i)).toBeInTheDocument();
    await expect.element(screen.getByText(/\$300/)).toBeInTheDocument();
    await cleanup();

    // step 2: platform admin sees the request
    screen = await render_redeem_requests();

    await expect.element(screen.getByText(/redeem units/i)).toBeInTheDocument();
    await expect.element(screen.getByText(/\$300/)).toBeInTheDocument();

    // step 3: admin clicks Approve
    await screen.getByRole("link", { name: /approve/i }).click();

    // verdict dialog
    await expect
      .element(screen.getByText(/you are about to approve/i))
      .toBeInTheDocument();
    (
      screen.getByRole("button", { name: /submit/i }).element() as HTMLElement
    ).click();

    // redirects back to list — request gone from pending (now final)
    await expect
      .element(screen.getByText(/redeem units/i))
      .not.toBeInTheDocument();
    await cleanup();

    // step 4: user sees result on investments page
    screen = await render_investments(npo.id);

    // tx status is now Final
    await expect.element(screen.getByText(/final/i)).toBeInTheDocument();
    await cleanup();

    // step 5: dashboard shows updated state — payout created from lock withdrawal
    screen = await render_dashboard(npo.id);

    await expect
      .element(
        screen.getByRole("heading", {
          level: 1,
          name: "Dashboard",
          exact: true,
        })
      )
      .toBeInTheDocument();
    // investments figure decreased
    await expect
      .element(screen.getByText("$700.00", { exact: true }))
      .toBeInTheDocument();
    // grant item created (payout from lock source)
    expect(screen.getByText(/\$300/).elements().length).toBeGreaterThanOrEqual(
      1
    );
  });
});

describe("cross-page — platform admin rejects redemption", () => {
  it("reject restores balance, user sees cancelled tx", async () => {
    const npo = await seed_npo({ lock_units: 100 });
    await seed_nav_log({
      price: 10,
      units: 100,
      value: 1000,
      holders: { [npo.id]: 100 },
    });

    // user withdraws $300
    let screen = await render_investments_with_withdraw(npo.id);

    await expect.element(screen.getByText(/\$1,000/)).toBeInTheDocument();
    await screen.getByRole("link", { name: /withdraw/i }).click();
    await expect
      .element(screen.getByRole("heading", { name: /withdraw/i }))
      .toBeVisible();
    await screen.getByLabelText(/amount/i).fill("300");
    (
      screen.getByRole("button", { name: /submit/i }).element() as HTMLElement
    ).click();

    await expect.element(screen.getByText(/pending/i)).toBeInTheDocument();
    await cleanup();

    // platform admin rejects
    screen = await render_redeem_requests();

    await expect.element(screen.getByText(/redeem units/i)).toBeInTheDocument();
    await screen.getByRole("link", { name: /reject/i }).click();

    await expect
      .element(screen.getByText(/you are about to reject/i))
      .toBeInTheDocument();
    (
      screen.getByRole("button", { name: /submit/i }).element() as HTMLElement
    ).click();

    await expect
      .element(screen.getByText(/redeem units/i))
      .not.toBeInTheDocument();
    await cleanup();

    // user sees cancelled tx, balance restored
    screen = await render_investments(npo.id);

    await expect.element(screen.getByText(/^cancelled$/i)).toBeInTheDocument();
    // balance restored: lock_units back to 100, price=10 → $1,000
    await expect.element(screen.getByText(/\$1,000/)).toBeInTheDocument();
  });
});

describe("dashboard loader — where payouts go", () => {
  const load = (npo_id: number) =>
    dashboard_loader({
      context: { get: (k: unknown) => (k === admin_ctx ? npo_id : undefined) },
    } as any);
  const file_bank = (
    npo_id: number,
    id: string,
    status: "default" | "under-review",
    bank_summary = ""
  ) =>
    test_db
      .current!.db.insert(banking_apps)
      .values({ id, npo_id, status, bank_summary });

  it("names the default bank as where the money goes", async () => {
    const npo = await seed_npo();
    await file_bank(npo!.id, "bank-1", "default", "Chase ••1234");

    const data = await load(npo!.id);

    expect(data.payout_to).toEqual({ kind: "bank", summary: "Chase ••1234" });
    expect(data.bank_pending).toBe(false);
  });

  it("a bank filed and not yet reviewed is pending, not on file", async () => {
    const npo = await seed_npo();
    await file_bank(npo!.id, "bank-1", "under-review");

    const data = await load(npo!.id);

    expect(data.payout_to).toEqual({ kind: "none" });
    expect(data.bank_pending).toBe(true);
  });

  it("a second bank under review beside the default is not pending", async () => {
    const npo = await seed_npo();
    await file_bank(npo!.id, "bank-1", "default", "Chase ••1234");
    await file_bank(npo!.id, "bank-2", "under-review");

    const data = await load(npo!.id);

    expect(data.payout_to.kind).toBe("bank");
    expect(data.bank_pending).toBe(false);
  });

  it("with no bank filed, payouts go nowhere and nothing is pending", async () => {
    const npo = await seed_npo();

    const data = await load(npo!.id);

    expect(data.payout_to).toEqual({ kind: "none" });
    expect(data.bank_pending).toBe(false);
  });

  it.each([
    ["manual_wire", true],
    ["wise", false],
  ] as const)(
    "a nonprofit paid by %s: by_hand is %s",
    async (payout_method, by_hand) => {
      const npo = await seed_npo({ payout_method });

      const data = await load(npo!.id);

      expect(data.by_hand).toBe(by_hand);
    }
  );

  it("a nonprofit paid by hand sees no payout date", async () => {
    const npo = await seed_npo({ payout_method: "manual_wire" });
    await seed_nav_log({ price: 1, units: 0, value: 0 });
    await file_bank(npo!.id, "bank-1", "default", "Chase ••1234");
    // the line shows once there is a payout history
    await test_db.current!.db.insert(payouts).values({
      id: "p-1",
      source_id: "don-1",
      npo_id: npo!.id,
      source: "donation",
      type: "settled",
      amount: 250,
      date: "2026-11-09T15:00:00.000Z",
    });

    const screen = await render_dashboard(npo!.id);

    await expect
      .element(
        screen.getByText(/our team will review your payout and send it to/i)
      )
      .toBeVisible();
    expect(screen.getByText(/will be paid out to/i).query()).toBeNull();
  });
});

describe("dashboard — returned payout notice", () => {
  const seed_payout = (
    npo_id: number,
    id: string,
    o: { type: "returned" | "settled"; amount: number; date: string }
  ) =>
    test_db.current!.db.insert(payouts).values({
      id,
      source_id: `don-${id}`,
      npo_id,
      source: "donation",
      ...o,
    });
  const notice = (screen: Awaited<ReturnType<typeof render_dashboard>>) =>
    screen.getByRole("region", { name: "Your bank sent a payout back" });

  it("names the one returned payout's amount and date, and links to the bank details", async () => {
    const npo = await seed_npo();
    await seed_nav_log({ price: 1, units: 0, value: 0 });
    await seed_payout(npo.id, "p-ret", {
      type: "returned",
      amount: 250,
      date: "2026-11-09T15:00:00.000Z",
    });

    const screen = await render_dashboard(npo.id);

    await expect.element(notice(screen)).toBeVisible();
    await expect
      .element(
        page
          .elementLocator(notice(screen).element())
          .getByText(
            "$250.00 from Nov 9 didn't reach your bank account, so it's back in your balance. Update your bank details, and it goes out again once the new ones are approved.",
            { exact: true }
          )
      )
      .toBeVisible();
    await expect
      .element(
        screen.getByRole("link", { name: "Update bank details", exact: true })
      )
      .toHaveAttribute("href", `/admin/${npo.id}/banking`);
    // the grant items card shows the same payout with its (!) explanation
    await expect
      .element(screen.getByText("Returned", { exact: true }))
      .toBeVisible();
    await screen.getByRole("button", { name: "What Returned means" }).click();
    await expect
      .element(
        screen.getByRole("tooltip", { name: /Your bank sent this back/ })
      )
      .toBeVisible();
  });

  it("once new bank details are filed, says they are under review and asks for nothing", async () => {
    const npo = await seed_npo();
    await seed_nav_log({ price: 1, units: 0, value: 0 });
    await test_db.current!.db.insert(banking_apps).values([
      { id: "bank-1", npo_id: npo.id, status: "default", bank_summary: "" },
      {
        id: "bank-2",
        npo_id: npo.id,
        status: "under-review",
        bank_summary: "",
      },
    ]);
    await seed_payout(npo.id, "p-ret", {
      type: "returned",
      amount: 250,
      date: "2026-11-09T15:00:00.000Z",
    });

    const screen = await render_dashboard(npo.id);

    await expect
      .element(
        page
          .elementLocator(notice(screen).element())
          .getByText(
            "$250.00 from Nov 9 didn't reach your bank account, so it's back in your balance. Your new bank details are under review. Once they're approved, the payout goes out again.",
            { exact: true }
          )
      )
      .toBeVisible();
    await expect
      .element(
        screen.getByRole("link", { name: "View bank details", exact: true })
      )
      .toHaveAttribute("href", `/admin/${npo.id}/banking`);
  });

  it("counts several returned payouts and sums them", async () => {
    const npo = await seed_npo();
    await seed_nav_log({ price: 1, units: 0, value: 0 });
    for (const [id, amount, date] of [
      ["p-1", 250, "2026-11-09T15:00:00.000Z"],
      ["p-2", 400, "2026-11-04T15:00:00.000Z"],
      ["p-3", 80, "2026-10-30T15:00:00.000Z"],
    ] as const) {
      await seed_payout(npo.id, id, { type: "returned", amount, date });
    }

    const screen = await render_dashboard(npo.id);

    await expect
      .element(
        page
          .elementLocator(notice(screen).element())
          .getByText(
            "3 payouts ($730.00) didn't reach your bank account, so they're back in your balance. Update your bank details, and they go out again once the new ones are approved.",
            { exact: true }
          )
      )
      .toBeVisible();
  });

  it("is absent when no payout was returned", async () => {
    const npo = await seed_npo();
    await seed_nav_log({ price: 1, units: 0, value: 0 });
    await seed_payout(npo.id, "p-ok", {
      type: "settled",
      amount: 250,
      date: "2026-11-09T15:00:00.000Z",
    });

    const screen = await render_dashboard(npo.id);

    await expect
      .element(screen.getByText("Savings", { exact: true }))
      .toBeVisible();
    expect(screen.getByText("Your bank sent a payout back").query()).toBeNull();
  });
});

describe("dashboard — bounced payout notice", () => {
  const SENT_AT = new Date(Date.now() - 5 * 86_400_000).toISOString();
  const SENT_ON = format(SENT_AT, "MMM d");
  const seed_bounced = async (
    npo_id: number,
    id: string,
    amount: number,
    type: "bounced" | "processing" | "settled" = "bounced",
    wise_state = "bounced_back"
  ) => {
    await test_db.current!.db.insert(settlements).values({
      id: `set-${id}`,
      other_id: `ref-${id}`,
      npo_id,
      date: SENT_AT,
      amount,
      status: type === "bounced" ? wise_state : "processing",
      recipient_id: "bank-old",
    });
    await test_db.current!.db.insert(payouts).values({
      id,
      source_id: `don-${id}`,
      npo_id,
      source: "donation",
      type,
      amount,
      date: "2026-11-01T15:00:00.000Z",
      settled_id: `set-${id}`,
    });
  };
  // the default bank the transfer bounced from, approved before it was sent
  const file_bank = (npo_id: number, at = "2026-06-01T00:00:00.000Z") =>
    test_db.current!.db.insert(banking_apps).values({
      id: `bank-${at}`,
      npo_id,
      status: "default",
      bank_summary: "Chase ••1234",
      date_created: at,
      updated_at: at,
    });
  const seed_returned_payout = (npo_id: number, id: string, amount: number) =>
    test_db.current!.db.insert(payouts).values({
      id,
      source_id: `don-${id}`,
      npo_id,
      source: "donation",
      type: "returned",
      amount,
      date: "2026-11-09T15:00:00.000Z",
    });
  type Screen = Awaited<ReturnType<typeof render_dashboard>>;
  const notice = (screen: Screen, name: string) =>
    screen.getByRole("region", { name });
  const bounce_notice = (screen: Screen) =>
    notice(screen, "Your bank didn't accept a payout");
  const bounce_hold = (screen: Screen) =>
    screen.getByText(/Payouts are paused while this payout comes back/);
  const return_hold = (screen: Screen) =>
    screen.getByText(/Payouts are on hold until your/);

  it("a failed transfer still shows its amount after a switch to manual wire and does not pause payouts", async () => {
    const npo = await seed_npo({ payout_method: "manual_wire" });
    await seed_nav_log({ price: 1, units: 0, value: 0 });
    await file_bank(npo.id);
    await seed_bounced(npo.id, "p-b", 481.5);

    const screen = await render_dashboard(npo.id);

    await expect.element(bounce_notice(screen)).toBeVisible();
    const message = bounce_notice(screen).element().textContent;
    expect(message).toContain("$481.50");
    expect(message).not.toMatch(/Update your bank details|once.*approved/i);
    expect(bounce_hold(screen).query()).toBeNull();
    expect(
      screen.getByRole("link", { name: "Update bank details" }).query()
    ).toBeNull();
    await screen.getByRole("button", { name: "What Bounced means" }).click();
    await expect
      .element(screen.getByRole("tooltip"))
      .toHaveTextContent(
        "Your bank didn't accept this payout, and the money is on its way back to your balance."
      );
    await expect
      .element(
        screen.getByText(/our team will review your payout and send it to/i)
      )
      .toBeVisible();
  });

  it("a returned payout after a switch to manual wire stays visible without pausing payouts or asking for bank details", async () => {
    const npo = await seed_npo({ payout_method: "manual_wire" });
    await seed_nav_log({ price: 1, units: 0, value: 0 });
    await file_bank(npo.id);
    await test_db.current!.db.insert(settlements).values({
      id: "set-r",
      npo_id: npo.id,
      date: "2026-11-09T15:00:00.000Z",
      amount: 250,
      status: "returned",
      recipient_id: "bank-old",
    });
    await seed_returned_payout(npo.id, "p-r", 250);

    const screen = await render_dashboard(npo.id);

    const returned_notice = notice(screen, "Your bank sent a payout back");
    await expect.element(returned_notice).toBeVisible();
    expect(returned_notice.element().textContent).toContain("$250.00");
    expect(returned_notice.element().textContent).not.toMatch(
      /Update your bank details|once new bank details are approved/i
    );
    expect(
      screen.getByRole("link", { name: "Update bank details" }).query()
    ).toBeNull();
    expect(return_hold(screen).query()).toBeNull();
    await screen.getByRole("button", { name: "What Returned means" }).click();
    await expect
      .element(screen.getByRole("tooltip"))
      .toHaveTextContent(
        "Your bank sent this back, and the money is in your balance."
      );
  });

  it("an awaiting-repair return after a switch to manual wire does not say payouts are paused", async () => {
    const npo = await seed_npo({ payout_method: "manual_wire" });
    await seed_nav_log({ price: 1, units: 0, value: 0 });
    await file_bank(npo.id);
    await test_db.current!.db.insert(settlements).values({
      id: "set-ar-w",
      other_id: "ref-ar-w",
      npo_id: npo.id,
      date: new Date().toISOString(),
      amount: 300,
      status: "awaiting_repair",
      recipient_id: "bank-old",
    });

    const screen = await render_dashboard(npo.id);

    const awaiting_notice = notice(screen, "Your bank sent a payout back");
    await expect.element(awaiting_notice).toBeVisible();
    expect(awaiting_notice.element().textContent).toContain("$300.00");
    expect(awaiting_notice.element().textContent).toContain(
      "We're checking which donations it covered"
    );
    expect(awaiting_notice.element().textContent).not.toMatch(
      /payouts are paused until|Update your bank details/i
    );
    expect(
      screen.getByRole("link", { name: "Update bank details" }).query()
    ).toBeNull();
    expect(return_hold(screen).query()).toBeNull();
  });

  it("a charged-back payout after a switch to manual wire still shows its amount without pausing payouts", async () => {
    const npo = await seed_npo({ payout_method: "manual_wire" });
    await seed_nav_log({ price: 1, units: 0, value: 0 });
    await file_bank(npo.id);
    await seed_bounced(npo.id, "p-c", 481.5, "bounced", "charged_back");

    const screen = await render_dashboard(npo.id);

    const reversed = notice(screen, "A payout was reversed");
    await expect.element(reversed).toBeVisible();
    expect(reversed.element().textContent).toContain("$481.50");
    expect(reversed.element().textContent).not.toMatch(
      /Payouts stay paused until/i
    );
    expect(
      screen.getByRole("link", { name: "Add bank account" }).query()
    ).toBeNull();
    expect(screen.getByText(/Payouts are on hold until/).query()).toBeNull();
  });

  it("bounced only: the bounce notice names the amount and date, drops the pause sentence, and BounceHold replaces the payout strip", async () => {
    const npo = await seed_npo();
    await seed_nav_log({ price: 1, units: 0, value: 0 });
    await file_bank(npo.id);
    await seed_bounced(npo.id, "p-b", 481.5);

    const screen = await render_dashboard(npo.id);

    await expect.element(bounce_notice(screen)).toBeVisible();
    await expect
      .element(
        page
          .elementLocator(bounce_notice(screen).element())
          .getByText(
            `$481.50 from ${SENT_ON} couldn't be delivered to your bank account and is on its way back to your balance. Update your bank details. Once the new ones are approved, the money goes out again when it's back in your balance.`,
            { exact: true }
          )
      )
      .toBeVisible();
    expect(screen.getByText(/paused until/).query()).toBeNull();
    await expect
      .element(
        screen.getByRole("link", { name: "Update bank details", exact: true })
      )
      .toHaveAttribute("href", `/admin/${npo.id}/banking`);
    await expect
      .element(bounce_hold(screen))
      .toHaveTextContent(
        "Payouts are paused while this payout comes back to your balance. Donations wait in your Better Giving balance. Nothing is lost."
      );
    expect(return_hold(screen).query()).toBeNull();
    expect(screen.getByText(/will be paid out/).query()).toBeNull();
  });

  it("with new bank details under review, the notice says so and the hold waits on their approval", async () => {
    const npo = await seed_npo();
    await seed_nav_log({ price: 1, units: 0, value: 0 });
    await file_bank(npo.id);
    await test_db.current!.db.insert(banking_apps).values({
      id: "bank-new",
      npo_id: npo.id,
      status: "under-review",
      bank_summary: "Chase ••9999",
    });
    await seed_bounced(npo.id, "p-b", 481.5);

    const screen = await render_dashboard(npo.id);

    await expect
      .element(
        page
          .elementLocator(bounce_notice(screen).element())
          .getByText(/Your new bank details are under review\.$/)
      )
      .toBeVisible();
    await expect.element(return_hold(screen)).toBeVisible();
  });

  it("counts several bounced payouts and sums them", async () => {
    const npo = await seed_npo();
    await seed_nav_log({ price: 1, units: 0, value: 0 });
    await seed_bounced(npo.id, "p-1", 481.5);
    await seed_bounced(npo.id, "p-2", 18.5);

    const screen = await render_dashboard(npo.id);

    await expect
      .element(
        page
          .elementLocator(bounce_notice(screen).element())
          .getByText(
            "2 payouts ($500.00) couldn't be delivered to your bank account and are on their way back to your balance. Update your bank details. Once the new ones are approved, the money goes out again when it's back in your balance.",
            { exact: true }
          )
      )
      .toBeVisible();
  });

  it("returned only: the returned notice and ReturnHold, unchanged", async () => {
    const npo = await seed_npo();
    await seed_nav_log({ price: 1, units: 0, value: 0 });
    await file_bank(npo.id);
    await test_db.current!.db.insert(settlements).values({
      id: "set-r",
      npo_id: npo.id,
      date: "2026-11-09T15:00:00.000Z",
      amount: 250,
      status: "returned",
      recipient_id: "bank-old",
    });
    await seed_returned_payout(npo.id, "p-r", 250);

    const screen = await render_dashboard(npo.id);

    await expect
      .element(notice(screen, "Your bank sent a payout back"))
      .toBeVisible();
    await expect.element(return_hold(screen)).toBeVisible();
    expect(bounce_notice(screen).query()).toBeNull();
    expect(bounce_hold(screen).query()).toBeNull();
  });

  it("bounced and returned: one notice with the mixed copy and summed total, and ReturnHold", async () => {
    const npo = await seed_npo();
    await seed_nav_log({ price: 1, units: 0, value: 0 });
    await file_bank(npo.id);
    await seed_returned_payout(npo.id, "p-r", 250);
    await seed_bounced(npo.id, "p-b", 481.5);

    const screen = await render_dashboard(npo.id);

    // exactly one notice: the returned and awaiting notices share a title
    expect(
      screen.getByText("Your bank sent a payout back").elements()
    ).toHaveLength(1);
    await expect
      .element(
        page
          .elementLocator(
            notice(screen, "Your bank sent a payout back").element()
          )
          .getByText(
            "2 payouts ($731.50) didn't reach your bank account: 1 back in your balance and 1 still on the way back. Update your bank details. Once the new ones are approved, each payout goes out again when its money is back in your balance.",
            { exact: true }
          )
      )
      .toBeVisible();
    await expect
      .element(
        screen.getByRole("link", { name: "Update bank details", exact: true })
      )
      .toBeVisible();
    expect(bounce_notice(screen).query()).toBeNull();
    await expect.element(return_hold(screen)).toBeVisible();
    expect(bounce_hold(screen).query()).toBeNull();
  });

  it("awaiting repair: only the awaiting notice and ReturnHold, however much is bounced", async () => {
    const npo = await seed_npo();
    await seed_nav_log({ price: 1, units: 0, value: 0 });
    await file_bank(npo.id);
    await seed_bounced(npo.id, "p-b", 481.5);
    await test_db.current!.db.insert(settlements).values({
      id: "set-ar",
      other_id: "ref-ar",
      npo_id: npo.id,
      date: new Date().toISOString(),
      amount: 300,
      status: "awaiting_repair",
      recipient_id: "bank-old",
    });

    const screen = await render_dashboard(npo.id);

    // exactly one notice: the returned and awaiting notices share a title
    expect(
      screen.getByText("Your bank sent a payout back").elements()
    ).toHaveLength(1);
    await expect
      .element(notice(screen, "Your bank sent a payout back"))
      .toBeVisible();
    expect(bounce_notice(screen).query()).toBeNull();
    await expect.element(return_hold(screen)).toBeVisible();
  });

  it("a Sending payout alone: no notice, and the usual payout strip", async () => {
    const npo = await seed_npo();
    await seed_nav_log({ price: 1, units: 0, value: 0 });
    await file_bank(npo.id);
    await seed_bounced(npo.id, "p-s", 300, "processing");

    const screen = await render_dashboard(npo.id);

    // once in each of the payout and grant history tables
    await expect
      .element(screen.getByText("Sending", { exact: true }).first())
      .toBeVisible();
    expect(screen.getByRole("region").elements()).toHaveLength(0);
    expect(bounce_hold(screen).query()).toBeNull();
    expect(return_hold(screen).query()).toBeNull();
    await expect.element(screen.getByText(/will be paid out/)).toBeVisible();
  });

  it("a different bank approved after the bounce lifts the hold: no notice, and the payout strip returns", async () => {
    const npo = await seed_npo();
    await seed_nav_log({ price: 1, units: 0, value: 0 });
    await seed_bounced(npo.id, "p-n", 481.5);
    await test_db.current!.db.insert(banking_apps).values({
      id: "bank-new",
      npo_id: npo.id,
      status: "default",
      bank_summary: "Chase ••9999",
      date_created: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    const screen = await render_dashboard(npo.id);

    await expect.element(screen.getByText(/will be paid out/)).toBeVisible();
    expect(bounce_notice(screen).query()).toBeNull();
    expect(bounce_hold(screen).query()).toBeNull();
  });

  it("BounceHold is singular for one bounced payout and plural for several", async () => {
    const one = await seed_npo();
    await seed_nav_log({ price: 1, units: 0, value: 0 });
    await file_bank(one.id);
    await seed_bounced(one.id, "p-1", 481.5);
    const single = await render_dashboard(one.id);
    await expect
      .element(
        single.getByText(/Payouts are paused while this payout comes back/)
      )
      .toBeVisible();
    await single.unmount();
    await test_db.current!.db.delete(payouts);
    await test_db.current!.db.delete(settlements);
    await seed_bounced(one.id, "p-2", 100);
    await seed_bounced(one.id, "p-3", 50);
    const several = await render_dashboard(one.id);
    await expect
      .element(
        several.getByText(/Payouts are paused while these payouts come back/)
      )
      .toBeVisible();
  });

  describe("charged back", () => {
    const charged_notice = (screen: Screen) =>
      notice(screen, "A payout was reversed");
    const charged_hold = (screen: Screen) =>
      screen.getByText(/Payouts are on hold until you add a different/);

    it("shows the reversed notice and ChargedBackHold, and not ReturnHold, BounceHold or the payout strip", async () => {
      const npo = await seed_npo();
      await seed_nav_log({ price: 1, units: 0, value: 0 });
      await file_bank(npo.id);
      await seed_bounced(npo.id, "p-c", 481.5, "bounced", "charged_back");

      const screen = await render_dashboard(npo.id);

      await expect
        .element(
          page
            .elementLocator(charged_notice(screen).element())
            .getByText(
              `$481.50 from ${SENT_ON} was reversed after it was sent, and it hasn't come back to your balance. We're sorting it out by hand. Payouts stay paused until you add a different bank account and it's approved.`,
              { exact: true }
            )
        )
        .toBeVisible();
      await expect
        .element(
          screen.getByRole("link", { name: "Add bank account", exact: true })
        )
        .toHaveAttribute("href", `/admin/${npo.id}/banking`);
      await expect
        .element(charged_hold(screen))
        .toHaveTextContent(
          "Payouts are on hold until you add a different bank account and it's approved. Donations wait in your Better Giving balance."
        );
      expect(charged_hold(screen).element().textContent).not.toMatch(
        /Nothing is lost/
      );
      expect(bounce_notice(screen).query()).toBeNull();
      expect(return_hold(screen).query()).toBeNull();
      expect(bounce_hold(screen).query()).toBeNull();
      expect(screen.getByText(/will be paid out/).query()).toBeNull();
    });

    it("with a new account under review, the notice and the hold wait on its approval", async () => {
      const npo = await seed_npo();
      await seed_nav_log({ price: 1, units: 0, value: 0 });
      await file_bank(npo.id);
      await test_db.current!.db.insert(banking_apps).values({
        id: "bank-new",
        npo_id: npo.id,
        status: "under-review",
        bank_summary: "Chase ••9999",
      });
      await seed_bounced(npo.id, "p-c", 481.5, "bounced", "charged_back");

      const screen = await render_dashboard(npo.id);

      await expect
        .element(
          page
            .elementLocator(charged_notice(screen).element())
            .getByText(
              /Your new bank account is under review, and payouts stay paused until it's approved\.$/
            )
        )
        .toBeVisible();
      await expect
        .element(screen.getByText(/Payouts are on hold until your new/))
        .toHaveTextContent(
          "Payouts are on hold until your new bank account is approved. Donations wait in your Better Giving balance."
        );
    });

    it("the rows explain a reversed payout and grant, not a bounce", async () => {
      const npo = await seed_npo();
      await seed_nav_log({ price: 1, units: 0, value: 0 });
      await file_bank(npo.id);
      await seed_bounced(npo.id, "p-c", 481.5, "bounced", "charged_back");

      const screen = await render_dashboard(npo.id);

      await expect
        .element(
          screen.getByRole("button", {
            name: "What this reversed payout means",
          })
        )
        .toBeVisible();
      await expect
        .element(
          screen.getByRole("button", { name: "What this reversed grant means" })
        )
        .toBeVisible();
      expect(
        screen.getByRole("button", { name: "What Bounced means" }).query()
      ).toBeNull();
    });

    it("charged back and returned: only the reversed notice shows", async () => {
      const npo = await seed_npo();
      await seed_nav_log({ price: 1, units: 0, value: 0 });
      await file_bank(npo.id);
      await seed_returned_payout(npo.id, "p-r", 250);
      await seed_bounced(npo.id, "p-c", 481.5, "bounced", "charged_back");

      const screen = await render_dashboard(npo.id);

      await expect.element(charged_notice(screen)).toBeVisible();
      expect(
        screen.getByText("Your bank sent a payout back").query()
      ).toBeNull();
      await expect.element(charged_hold(screen)).toBeVisible();
    });

    it("an older charged-back payout is not counted in a newer return's notice", async () => {
      const npo = await seed_npo();
      await seed_nav_log({ price: 1, units: 0, value: 0 });
      await file_bank(npo.id);
      // reversed a while ago, then a return became the latest hold
      await seed_bounced(npo.id, "p-old", 481.5, "bounced", "charged_back");
      await test_db
        .current!.db.update(settlements)
        .set({ date: new Date(Date.now() - 20 * 86_400_000).toISOString() });
      await test_db.current!.db.insert(settlements).values({
        id: "set-ret",
        other_id: "ref-ret",
        npo_id: npo.id,
        date: new Date().toISOString(),
        amount: 250,
        status: "returned",
        recipient_id: "bank-old",
      });
      await seed_returned_payout(npo.id, "p-ret", 250);

      const screen = await render_dashboard(npo.id);

      await expect
        .element(
          page
            .elementLocator(
              notice(screen, "Your bank sent a payout back").element()
            )
            .getByText(/^\$250\.00 from .* didn't reach your bank account/)
        )
        .toBeVisible();
      expect(screen.getByText(/\$731\.50/).query()).toBeNull();
      expect(charged_notice(screen).query()).toBeNull();
    });

    it("awaiting repair still wins", async () => {
      const npo = await seed_npo();
      await seed_nav_log({ price: 1, units: 0, value: 0 });
      await file_bank(npo.id);
      await seed_bounced(npo.id, "p-c", 481.5, "bounced", "charged_back");
      await test_db.current!.db.insert(settlements).values({
        id: "set-ar2",
        other_id: "ref-ar2",
        npo_id: npo.id,
        date: new Date().toISOString(),
        amount: 300,
        status: "awaiting_repair",
        recipient_id: "bank-old",
      });

      const screen = await render_dashboard(npo.id);

      await expect
        .element(notice(screen, "Your bank sent a payout back"))
        .toBeVisible();
      expect(charged_notice(screen).query()).toBeNull();
      expect(charged_hold(screen).query()).toBeNull();
      await expect.element(return_hold(screen)).toBeVisible();
    });
  });

  it("is absent once the bounce is delivered late", async () => {
    const npo = await seed_npo();
    await seed_nav_log({ price: 1, units: 0, value: 0 });
    await seed_bounced(npo.id, "p-d", 481.5, "settled");

    const screen = await render_dashboard(npo.id);

    await expect
      .element(screen.getByText("Savings", { exact: true }))
      .toBeVisible();
    expect(bounce_notice(screen).query()).toBeNull();
  });
});

describe("dashboard — payout strip during a return hold", () => {
  const RETURNED_AT = "2026-11-09T15:00:00.000Z";
  const seed_returned = async (npo_id: number) => {
    await test_db.current!.db.insert(settlements).values({
      id: `set-${npo_id}`,
      npo_id,
      date: RETURNED_AT,
      amount: 250,
      status: "returned",
      // the account that bounced; the old bank filed below is the same one
      recipient_id: `bank-${npo_id}`,
    });
    await test_db.current!.db.insert(payouts).values({
      id: `p-${npo_id}`,
      source_id: `don-${npo_id}`,
      npo_id,
      source: "donation",
      type: "returned",
      amount: 250,
      date: RETURNED_AT,
    });
  };
  // the default account predates the returned transfer, so payouts stay held
  const file_old_bank = (npo_id: number) =>
    test_db.current!.db.insert(banking_apps).values({
      id: `bank-${npo_id}`,
      npo_id,
      status: "default",
      bank_summary: "Chase ••1234",
      date_created: "2026-11-01T15:00:00.000Z",
      updated_at: "2026-11-01T15:00:00.000Z",
    });
  const hold_sentence = (
    screen: Awaited<ReturnType<typeof render_dashboard>>
  ) => screen.getByText(/Payouts are on hold until your/);

  it("with a bank, shows the hold sentence and drops the Total / will-be-paid-out strip", async () => {
    const npo = await seed_npo();
    await seed_nav_log({ price: 1, units: 0, value: 0 });
    await seed_returned(npo.id);
    await file_old_bank(npo.id);

    const screen = await render_dashboard(npo.id);

    await expect.element(hold_sentence(screen)).toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "new bank details" }))
      .toHaveAttribute("href", `/admin/${npo.id}/banking`);
    await expect
      .element(
        screen.getByText(
          "are approved. Donations wait in your Better Giving balance. Nothing is lost."
        )
      )
      .toBeVisible();
    expect(screen.getByText("Total", { exact: true }).query()).toBeNull();
    expect(screen.getByText(/will be paid out/).query()).toBeNull();
  });

  it("without a hold, the payout strip renders as before", async () => {
    const npo = await seed_npo();
    await seed_nav_log({ price: 1, units: 0, value: 0 });
    await file_old_bank(npo.id);
    await test_db.current!.db.insert(payouts).values({
      id: "p-ok",
      source_id: "don-ok",
      npo_id: npo.id,
      source: "donation",
      type: "settled",
      amount: 250,
      date: RETURNED_AT,
    });

    const screen = await render_dashboard(npo.id);

    await expect
      .element(screen.getByText("Total", { exact: true }))
      .toBeVisible();
    await expect.element(screen.getByText(/will be paid out/)).toBeVisible();
    expect(hold_sentence(screen).query()).toBeNull();
  });

  it("held with no bank keeps the no-bank copy, not the hold sentence", async () => {
    const npo = await seed_npo();
    await seed_nav_log({ price: 1, units: 0, value: 0 });
    await seed_returned(npo.id);

    const screen = await render_dashboard(npo.id);

    await expect
      .element(
        screen.getByText(/You have no way to receive grants right now\./)
      )
      .toBeVisible();
    expect(hold_sentence(screen).query()).toBeNull();
  });
});

describe("dashboard — awaiting repair notice", () => {
  const sent = "2026-11-12T15:00:00.000Z";
  const load = (npo_id: number) =>
    dashboard_loader({
      context: { get: (k: unknown) => (k === admin_ctx ? npo_id : undefined) },
    } as any);
  const file_old_bank = (npo_id: number) =>
    test_db.current!.db.insert(banking_apps).values({
      id: `bank-${npo_id}`,
      npo_id,
      status: "default",
      bank_summary: "Chase ••1234",
      date_created: "2026-11-01T15:00:00.000Z",
      updated_at: "2026-11-01T15:00:00.000Z",
    });
  // `recipient`: the account the transfer bounced from, the old bank by default
  const settle = (
    npo_id: number,
    status: string,
    recipient = `bank-${npo_id}`
  ) =>
    test_db.current!.db.insert(settlements).values({
      id: `set-${npo_id}`,
      npo_id,
      date: sent,
      amount: 1250,
      status,
      recipient_id: recipient,
    });

  it("is set, with the amount and date, only for an awaiting_repair hold", async () => {
    const npo = await seed_npo();
    await file_old_bank(npo.id);
    await settle(npo.id, "awaiting_repair");

    const data = await load(npo.id);

    expect(data.return_hold).toBe(true);
    expect(data.awaiting_repair).toEqual({
      amount: 1250,
      date: expect.stringContaining("2026-11-12"),
    });
  });

  describe("charged_back", () => {
    const seed_bounced_run = async (npo_id: number, wise_state: string) => {
      await settle(npo_id, wise_state);
      // a real transfer: the hold reads only runs that have one
      await test_db
        .current!.db.update(settlements)
        .set({ other_id: `ref-${npo_id}` });
      await test_db.current!.db.insert(payouts).values({
        id: `p-${npo_id}`,
        source_id: `don-${npo_id}`,
        npo_id,
        source: "donation",
        type: "bounced",
        amount: 1250,
        date: sent,
        settled_id: `set-${npo_id}`,
      });
    };

    it("is set, with the amount and date, only for a charged_back hold", async () => {
      const npo = await seed_npo();
      await file_old_bank(npo.id);
      await seed_bounced_run(npo.id, "charged_back");

      const data = await load(npo.id);

      expect(data.bounce_hold).toBe(true);
      expect(data.charged_back).toEqual({
        amount: 1250,
        date: expect.stringContaining("2026-11-12"),
      });
    });

    it("is null for a plain bounce", async () => {
      const npo = await seed_npo();
      await file_old_bank(npo.id);
      await seed_bounced_run(npo.id, "bounced_back");

      const data = await load(npo.id);

      expect(data.bounce_hold).toBe(true);
      expect(data.charged_back).toBeNull();
    });

    it("is null for a return", async () => {
      const npo = await seed_npo();
      await file_old_bank(npo.id);
      await settle(npo.id, "returned");

      expect((await load(npo.id)).charged_back).toBeNull();
    });

    it("is null with no hold", async () => {
      const npo = await seed_npo();

      expect((await load(npo.id)).charged_back).toBeNull();
    });
  });

  it("is not set for a returned hold, nor for one whose returned payouts were refunded", async () => {
    const npo = await seed_npo();
    await file_old_bank(npo.id);
    await settle(npo.id, "returned");

    const data = await load(npo.id);

    expect(data.return_hold).toBe(true);
    expect(data.awaiting_repair).toBeNull();
  });

  it("is not set for a hold whose returned payouts were all refunded", async () => {
    const npo = await seed_npo();
    await file_old_bank(npo.id);
    await settle(npo.id, "returned");
    await test_db.current!.db.insert(payouts).values({
      id: `p-${npo.id}`,
      source_id: `don-${npo.id}`,
      npo_id: npo.id,
      source: "donation",
      type: "refunded",
      amount: 1250,
      date: sent,
      settled_id: `set-${npo.id}`,
      settled_date: sent,
    });

    const data = await load(npo.id);

    expect(data.return_hold).toBe(true);
    expect(data.returned).toBeNull();
    expect(data.awaiting_repair).toBeNull();
  });

  it("is not set once a newer default account lifts the hold", async () => {
    const npo = await seed_npo();
    await settle(npo.id, "awaiting_repair", "bank-old");
    await test_db.current!.db.insert(banking_apps).values({
      id: `bank-${npo.id}`,
      npo_id: npo.id,
      status: "default",
      date_created: "2026-11-13T15:00:00.000Z",
      updated_at: "2026-11-13T15:00:00.000Z",
    });

    const data = await load(npo.id);

    expect(data.return_hold).toBe(false);
    expect(data.awaiting_repair).toBeNull();
  });

  it("AwaitingNotice names the amount and date, says payouts are paused, and links to the bank details", async () => {
    const Stub = createRoutesStub([
      {
        path: "/admin/:id",
        Component: Outlet,
        children: [
          {
            path: "dashboard",
            Component: () => (
              <AwaitingNotice amount={1250} date={sent} in_review={false} />
            ),
          },
        ],
      },
    ]);
    const screen = await render(
      <Stub initialEntries={["/admin/7/dashboard"]} />
    );

    await expect
      .element(
        screen.getByRole("region", { name: "Your bank sent a payout back" })
      )
      .toBeVisible();
    await expect
      .element(
        screen.getByText(
          "$1,250.00 from Nov 12 didn't reach your bank account. We're checking which donations it covered and will add them back to your balance. Payouts are paused until you update your bank details and the new ones are approved.",
          { exact: true }
        )
      )
      .toBeVisible();
    await expect
      .element(
        screen.getByRole("link", { name: "Update bank details", exact: true })
      )
      .toHaveAttribute("href", "/admin/7/banking");
  });
});
