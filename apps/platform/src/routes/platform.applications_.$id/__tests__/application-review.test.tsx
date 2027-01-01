import { eq } from "drizzle-orm";
import { createRoutesStub } from "react-router";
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
import { page, userEvent } from "vitest/browser";
import { layer_ready, settle_frames } from "#/__tests__/fixtures/layer-ready";
import {
  clear_queue_events,
  get_queue_events,
} from "#/__tests__/fixtures/queue";
import { reset_viewport } from "#/__tests__/fixtures/viewport";
import { user } from "$/pg/schema/auth";
import { banking_apps } from "$/pg/schema/banking";
import { npos } from "$/pg/schema/npo";
import { npo_wire_details } from "$/pg/schema/payout";
import {
  registration_wire_details,
  registrations,
} from "$/pg/schema/registration";
import { user_npo_memberships } from "$/pg/schema/user";
import type { TestDb } from "$/pg/test-utils/pglite";

// --- test db (assigned in beforeAll, accessed via getter in mock) ---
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

vi.mock("$/kit/queue", async () =>
  // every write here is fresh, so every repeat is still inside the window
  (await import("#/__tests__/fixtures/queue")).make_queue_mock({
    in_dedupe_window: true,
  })
);

vi.mock("$/kit/wise", () => ({
  wise: {
    v2_account: vi.fn(async () => ({
      id: 123,
      longAccountSummary: "Test Bank ***1234",
      name: { fullName: "Test Org" },
      currency: "USD",
      country: "US",
      type: "aba",
      legalEntityType: "BUSINESS" as const,
      displayFields: [
        { key: "accountNumber", label: "Account", value: "***1234" },
      ],
    })),
    // none of the balances we hold shares the account number above
  },
}));

vi.mock("#/.server/auth", async () =>
  (await import("$/auth/test-utils")).make_auth_mock({ session: true })
);

vi.mock("#/.server/toast", () => ({
  dataWithSuccess: vi.fn((_data: unknown, msg: string) => ({ toast: msg })),
}));

import {
  type ActionFunction,
  data,
  type LoaderFunction,
  useLocation,
} from "react-router";
import { get_session } from "#/.server/auth";
import { ErrorModal } from "#/components/error";
import { step_loader } from "#/pages/registration/data/step-loader";
// registration page imports for cross-page verification
import Dashboard from "#/routes/_app.register.$reg_id._steps.5/route";
import { submit_action } from "#/routes/_app.register.$reg_id._steps.5/submit-action";
import RegSuccess from "#/routes/_app.register.success/route";
import Prompt, {
  action,
} from "#/routes/platform.applications_.$id.$verdict/route";
import SuccessPrompt from "#/routes/platform.applications_.$id.success/route";
import type { V2RecipientAccount } from "#/types/bank-details";
import { doc_href } from "@/docs";
import type { IWireDetails } from "@/reg/wire";
import { wise } from "$/kit/wise";
import { reg_get, reg_put } from "$/pg/queries/registration";
import { create_test_db } from "$/pg/test-utils/pglite";
import { action as review_action, loader as review_loader } from "../api";
import { is_approvable } from "../approvable";
import Page, { meta } from "../route";

const mock_get_session = vi.mocked(get_session);
const TEST_EMAIL = "admin@example.com";

function set_authed(email = TEST_EMAIL) {
  mock_get_session.mockResolvedValue({
    user: {
      id: "test-user-id",
      email,
      role: null,
      name: email,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      first_name: "Jane",
      last_name: "Doe",
    } as any,
  });
}

// --- setup ---

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  await cleanup();
  await test_db.current!.db.delete(user_npo_memberships);
  await test_db.current!.db.delete(npo_wire_details);
  await test_db.current!.db.delete(banking_apps);
  await test_db.current!.db.delete(registrations);
  await test_db.current!.db.delete(npos);
  await test_db.current!.db.delete(user);
  mock_get_session.mockReset();
});

// --- helpers ---

async function seed_user(email = TEST_EMAIL) {
  await test_db
    .current!.db.insert(user)
    .values({
      id: "test-user-id",
      name: "Jane Doe",
      email,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      first_name: "Jane",
      last_name: "Doe",
    })
    .onConflictDoNothing();
}

async function seed_reg(
  overrides: Partial<typeof registrations.$inferInsert> = {}
) {
  // the first screen collects org type + identity, so a stored application
  // always has them
  const id = await reg_put({
    r_id: TEST_EMAIL,
    o_type: "501c3",
    o_ein: "123456789",
    o_hq_country: "United States",
  });
  if (Object.keys(overrides).length) {
    await test_db
      .current!.db.update(registrations)
      .set(overrides)
      .where(eq(registrations.id, id));
  }
  return id;
}

const CONTACT_FIELDS = {
  r_first_name: "Jane",
  r_last_name: "Doe",
  r_contact_number: "1234567890",
  o_name: "Test Org",
  r_org_role: "ceo",
  rm: "search-engines",
};

const ORG_FIELDS = {
  o_website: "https://example.com",
  o_hq_country: "United States",
  o_designation: "Charity",
};

const EIN_FIELDS: Partial<typeof registrations.$inferInsert> = {
  o_type: "501c3",
  o_ein: "123456789",
};

const BANKING_FIELDS = {
  o_bank_id: "wise-recipient-123",
  o_bank_statement: "https://example.com/bank.pdf",
};

const ALL_FIELDS = {
  ...CONTACT_FIELDS,
  ...ORG_FIELDS,
  ...EIN_FIELDS,
  ...BANKING_FIELDS,
  status: "02" as const,
};

// --- route stubs ---

const MOCK_WACC: V2RecipientAccount = {
  id: 123,
  longAccountSummary: "Test Bank ***1234",
  name: { fullName: "Test Org" },
  currency: "USD",
  country: "US",
  type: "aba",
  legalEntityType: "BUSINESS",
  displayFields: [{ key: "accountNumber", label: "Account", value: "***1234" }],
};

const test_loader: LoaderFunction = async ({ params }) => {
  const reg = await reg_get(params.id!);
  if (!reg) throw new Response("Not found", { status: 404 });
  return {
    reg,
    wacc: MOCK_WACC,
    wacc_unavailable: false,
    wire: null,
    approvable: is_approvable(reg, MOCK_WACC),
  };
};

const live_action: ActionFunction = async (args) => {
  const res = await review_action(args as any);
  if (!res) return res;
  return data(await res.json(), res.status);
};

async function render_review(id: string, sub = "") {
  const Stub = createRoutesStub([
    {
      id: "routes/platform.applications_.$id",
      path: "/platform/applications/:id",
      Component: Page,
      HydrateFallback: () => null,
      loader: test_loader,
      children: [
        { path: ":verdict", Component: Prompt, action: action as any },
        { path: "success", Component: SuccessPrompt },
      ],
    },
  ]);
  return await render(
    <Stub initialEntries={[`/platform/applications/${id}${sub}`]} />
  );
}

// the outage cases need the real loader — the flag is what it derives
async function render_review_live(
  id: string,
  {
    search = "",
    server_loader = review_loader as unknown as LoaderFunction,
  } = {}
) {
  const Stub = createRoutesStub([
    {
      path: "/platform/applications/:id",
      Component: Page,
      HydrateFallback: () => null,
      loader: server_loader,
      action: live_action,
      children: [
        { path: ":verdict", Component: Prompt, action: action as any },
      ],
    },
  ]);
  return await render(
    <Stub initialEntries={[`/platform/applications/${id}${search}`]} />
  );
}

async function render_registration(id: string) {
  set_authed();
  const Stub = createRoutesStub([
    {
      path: "/register",
      HydrateFallback: () => null,
      children: [
        {
          path: ":reg_id",
          children: [
            {
              path: "5",
              Component: Dashboard,
              loader: step_loader(5) as any,
              action: submit_action as any,
            },
          ],
        },
        {
          path: "success",
          Component: RegSuccess,
        },
      ],
    },
  ]);
  return await render(<Stub initialEntries={[`/register/${id}/5`]} />);
}

// --- tests ---

describe("rejection", () => {
  it("shows rejected badge + success after admin rejects", async () => {
    const id = await seed_reg(ALL_FIELDS);
    let screen = await render_review(id);

    // application details render
    await expect.element(screen.getByText("Test Org")).toBeInTheDocument();
    await expect.element(screen.getByText("123456789")).toBeInTheDocument();

    // click Reject → modal
    await screen.getByRole("link", { name: /reject/i }).click();
    await expect
      .element(screen.getByText(/changing application status/i))
      .toBeInTheDocument();

    // fill reason + submit
    await screen
      .getByLabelText(/reason for rejection/i)
      .fill("docs incomplete");
    // the dialog overlay intercepts pointer events;
    // use native DOM click to bypass
    (
      screen.getByRole("button", { name: /submit/i }).element() as HTMLElement
    ).click();

    // success prompt renders, parent revalidates with rejected state
    await expect
      .element(screen.getByRole("dialog").getByText("Review submitted"))
      .toBeVisible();
    // the prompt is modal: the page's links are out of reach until it closes
    (
      screen.getByRole("button", { name: "Close" }).element() as HTMLElement
    ).click();
    await expect
      .element(screen.getByText("Rejected", { exact: true }))
      .toBeInTheDocument();
    await expect
      .element(screen.getByRole("link", { name: /approve/i }))
      .toHaveAttribute("aria-disabled", "true");
    await expect
      .element(screen.getByRole("link", { name: /reject/i }))
      .toHaveAttribute("aria-disabled", "true");

    // queue events
    const events = get_queue_events();
    expect(events.some((e: any) => e.id === "reg-updated")).toBe(true);

    // --- registrant side: sees rejection + can resubmit ---
    await cleanup();
    clear_queue_events();
    screen = await render_registration(id);

    // the applicant reads the reason staff typed
    await expect
      .element(
        screen.getByRole("heading", { name: "Your application was rejected" })
      )
      .toBeVisible();
    await expect.element(screen.getByText("docs incomplete")).toBeVisible();

    await screen.getByRole("button", { name: "Resubmit" }).click();

    await expect
      .element(
        screen.getByRole("heading", { name: "Your application is in review" })
      )
      .toBeVisible();
  });
});

const VIEW = "?status=02&query=Test&sort_key=o_name&sort_dir=asc";

// the list stub prints the query string it was sent back to
async function render_review_from_list(id: string, sub = "") {
  const Stub = createRoutesStub([
    {
      path: "/platform/applications",
      Component: () => <p data-testid="list-search">{useLocation().search}</p>,
      HydrateFallback: () => null,
    },
    {
      id: "routes/platform.applications_.$id",
      path: "/platform/applications/:id",
      Component: Page,
      HydrateFallback: () => null,
      loader: test_loader,
      children: [
        { path: ":verdict", Component: Prompt, action: action as any },
        { path: "success", Component: SuccessPrompt },
      ],
    },
  ]);
  return await render(
    <Stub initialEntries={[`/platform/applications/${id}${sub}${VIEW}`]} />
  );
}

describe("back to the list", () => {
  it("Back carries the list's filters, search and sort", async () => {
    const id = await seed_reg(ALL_FIELDS);
    const screen = await render_review_from_list(id);

    await screen.getByRole("link", { name: "Back" }).click();

    await expect
      .element(screen.getByTestId("list-search"))
      .toHaveTextContent(VIEW);
  });

  it("the breadcrumb carries them too", async () => {
    const id = await seed_reg(ALL_FIELDS);
    const screen = await render_review_from_list(id);

    await screen.getByRole("link", { name: "NPO applications" }).click();

    await expect
      .element(screen.getByTestId("list-search"))
      .toHaveTextContent(VIEW);
  });

  it("keeps them through the verdict dialog and its Cancel", async () => {
    const id = await seed_reg(ALL_FIELDS);
    const screen = await render_review_from_list(id);

    await screen.getByRole("link", { name: /reject/i }).click();
    await expect
      .element(screen.getByText(/changing application status/i))
      .toBeVisible();
    (
      screen.getByRole("link", { name: "Cancel" }).element() as HTMLElement
    ).click();
    await screen.getByRole("link", { name: "Back" }).click();

    await expect
      .element(screen.getByTestId("list-search"))
      .toHaveTextContent(VIEW);
  });

  it("keeps them when Escape closes the verdict dialog", async () => {
    const id = await seed_reg(ALL_FIELDS);
    const screen = await render_review_from_list(id);

    await screen.getByRole("link", { name: /reject/i }).click();
    await expect
      .element(screen.getByText(/changing application status/i))
      .toBeVisible();
    // zag listens for Escape a frame after the dialog opens
    await layer_ready();
    await userEvent.keyboard("{Escape}");
    await expect
      .element(screen.getByText(/changing application status/i))
      .not.toBeInTheDocument();
    await screen.getByRole("link", { name: "Back" }).click();

    await expect
      .element(screen.getByTestId("list-search"))
      .toHaveTextContent(VIEW);
  });

  it("keeps them after a verdict, through the success prompt", async () => {
    const id = await seed_reg(ALL_FIELDS);
    const screen = await render_review_from_list(id);

    await screen.getByRole("link", { name: /reject/i }).click();
    await screen
      .getByLabelText(/reason for rejection/i)
      .fill("docs incomplete");
    (
      screen.getByRole("button", { name: /submit/i }).element() as HTMLElement
    ).click();
    await expect
      .element(screen.getByText(/review submitted/i))
      .toBeInTheDocument();
    (
      screen.getByRole("button", { name: "Close" }).element() as HTMLElement
    ).click();
    await screen.getByRole("link", { name: "Back" }).click();

    await expect
      .element(screen.getByTestId("list-search"))
      .toHaveTextContent(VIEW);
  });
});

describe("verdict dialog", () => {
  it("names the org when its URL is opened directly", async () => {
    const id = await seed_reg(ALL_FIELDS);
    const screen = await render_review(id, "/rejected");

    await expect
      .element(
        screen.getByRole("dialog").getByText("Test Org", { exact: true })
      )
      .toBeVisible();
  });
});

describe("approval", () => {
  it("approves from the dialog, with no error: whose account the bank is never blocks it", async () => {
    await seed_user();
    const id = await seed_reg(ALL_FIELDS);
    const Stub = createRoutesStub([
      {
        id: "routes/platform.applications_.$id",
        path: "/platform/applications/:id",
        Component: Page,
        HydrateFallback: () => null,
        loader: test_loader,
        children: [
          {
            path: ":verdict",
            Component: Prompt,
            ErrorBoundary: ErrorModal,
            action: action as any,
          },
        ],
      },
    ]);
    const screen = await render(
      <Stub initialEntries={[`/platform/applications/${id}/approved`]} />
    );

    (
      screen.getByRole("button", { name: /submit/i }).element() as HTMLElement
    ).click();

    await expect.poll(async () => (await reg_get(id))?.status).toBe("03");
    expect(
      screen.getByText("Unexpected Application Error!").query()
    ).toBeNull();
  });

  it("shows approved badge + success after admin approves", async () => {
    await seed_user();
    const id = await seed_reg(ALL_FIELDS);
    let screen = await render_review(id);

    await expect.element(screen.getByText("Test Org")).toBeInTheDocument();

    // click Approve → modal with payout warning
    await screen.getByRole("link", { name: /approve/i }).click();
    await expect
      .element(screen.getByText(/immediately payout all pending funds/i))
      .toBeInTheDocument();

    // submit — the dialog overlay intercepts pointer events;
    // use native DOM click to bypass
    (
      screen.getByRole("button", { name: /submit/i }).element() as HTMLElement
    ).click();

    // success prompt renders, parent revalidates with approved state
    await expect
      .element(screen.getByRole("dialog").getByText("Review submitted"))
      .toBeVisible();
    // the prompt is modal: the page's links are out of reach until it closes
    (
      screen.getByRole("button", { name: "Close" }).element() as HTMLElement
    ).click();
    await expect
      .element(screen.getByText("Approved", { exact: true }))
      .toBeInTheDocument();
    await expect
      .element(screen.getByRole("link", { name: /approve/i }))
      .toHaveAttribute("aria-disabled", "true");
    await expect
      .element(screen.getByRole("link", { name: /reject/i }))
      .toHaveAttribute("aria-disabled", "true");

    // queue events
    const events = get_queue_events();
    expect(events.some((e: any) => e.id === "banking-new")).toBe(true);
    expect(events.some((e) => e.id === "reg-updated")).toBe(true);

    // --- registrant side: sees account created ---
    await cleanup();
    screen = await render_registration(id);

    // step_loader(5) redirects approved registration to success page
    await expect
      .element(screen.getByText(/Test Org.*account has been created/i))
      .toBeInTheDocument();
    // links to the new NPO's admin profile
    await expect
      .element(screen.getByRole("link", { name: /start filling out/i }))
      .toHaveAttribute("href", expect.stringContaining("/admin/"));
  });
});

describe("already decided", () => {
  it("shows approved badge + disabled buttons", async () => {
    await seed_user();
    const id = await seed_reg({ ...ALL_FIELDS, status: "03" });
    const screen = await render_review(id);

    await expect
      .element(screen.getByText("Approved", { exact: true }))
      .toBeInTheDocument();
    await expect
      .element(screen.getByRole("link", { name: /approve/i }))
      .toHaveAttribute("aria-disabled", "true");
    await expect
      .element(screen.getByRole("link", { name: /reject/i }))
      .toHaveAttribute("aria-disabled", "true");
  });

  it("shows rejected badge + reason + disabled buttons", async () => {
    const id = await seed_reg({
      ...ALL_FIELDS,
      status: "04",
      status_rejected_reason: "missing docs",
    });
    const screen = await render_review(id);

    await expect
      .element(screen.getByText("Rejected", { exact: true }))
      .toBeInTheDocument();
    await expect.element(screen.getByText("missing docs")).toBeInTheDocument();
    await expect
      .element(screen.getByRole("link", { name: /approve/i }))
      .toHaveAttribute("aria-disabled", "true");
  });
});

describe("wise outage", () => {
  it("resolves the loader with a null account instead of a 500", async () => {
    const id = await seed_reg(ALL_FIELDS);
    vi.mocked(wise.v2_account).mockRejectedValueOnce("wise is down");

    const d = await (review_loader as any)({ params: { id } });

    expect(d.wacc).toBeNull();
    expect(d.wacc_unavailable).toBe(true);
    // the rest of the application is our own row and is untouched
    expect(d.reg.o_name).toBe("Test Org");
    expect(d.reg.o_ein).toBe("123456789");
  });

  it("renders the application with a bank-details-unavailable notice", async () => {
    const id = await seed_reg(ALL_FIELDS);
    vi.mocked(wise.v2_account).mockRejectedValueOnce("wise is down");

    const Stub = createRoutesStub([
      {
        path: "/platform/applications/:id",
        Component: Page,
        HydrateFallback: () => null,
        loader: review_loader as any,
        ErrorBoundary: () => <p>could not load the application</p>,
        children: [
          { path: ":verdict", Component: Prompt, action: action as any },
        ],
      },
    ]);
    const screen = await render(
      <Stub initialEntries={[`/platform/applications/${id}`]} />
    );

    // the nine rows off our own row still render
    await expect.element(screen.getByText("Test Org")).toBeInTheDocument();
    await expect.element(screen.getByText("123456789")).toBeInTheDocument();
    await expect
      .element(screen.getByText(/couldn't be loaded from the payout provider/i))
      .toBeInTheDocument();
    await expect
      .element(screen.getByText(/could not load the application/i))
      .not.toBeInTheDocument();
  });

  it("still shows the bank statement we hold ourselves", async () => {
    const id = await seed_reg(ALL_FIELDS);
    vi.mocked(wise.v2_account).mockRejectedValueOnce("wise is down");

    const screen = await render_review_live(id);

    // the artifact a reviewer cross-checks the account against is our own
    // registration data, so the outage must not take it down
    await expect
      .element(screen.getByText(BANKING_FIELDS.o_bank_statement))
      .toBeInTheDocument();
  });

  it("links no bank statement when none is on file", async () => {
    const id = await seed_reg({ ...ALL_FIELDS, o_bank_statement: null });
    vi.mocked(wise.v2_account).mockRejectedValueOnce("wise is down");

    const screen = await render_review_live(id);

    await expect
      .element(screen.getByText("Bank statement document"))
      .toBeInTheDocument();
    expect(
      screen.container.querySelector('a[href*="/api/docs"][href*="N%2FA"]')
    ).toBeNull();
  });

  it("disables Approve, since approval reads the account", async () => {
    const id = await seed_reg(ALL_FIELDS);
    vi.mocked(wise.v2_account).mockRejectedValueOnce("wise is down");

    const screen = await render_review_live(id);

    await expect
      .element(screen.getByRole("link", { name: /approve/i }))
      .toHaveAttribute("aria-disabled", "true");
    // rejecting never reads the account
    await expect
      .element(screen.getByRole("link", { name: /reject/i }))
      .not.toHaveAttribute("aria-disabled", "true");
  });

  it("shows no banking section at all when no account is on file", async () => {
    const id = await seed_reg({ ...ALL_FIELDS, o_bank_id: null });

    const Stub = createRoutesStub([
      {
        path: "/platform/applications/:id",
        Component: Page,
        HydrateFallback: () => null,
        loader: review_loader as any,
        children: [
          { path: ":verdict", Component: Prompt, action: action as any },
        ],
      },
    ]);
    const screen = await render(
      <Stub initialEntries={[`/platform/applications/${id}`]} />
    );

    await expect.element(screen.getByText("Test Org")).toBeInTheDocument();
    await expect
      .element(screen.getByText(/banking details/i))
      .not.toBeInTheDocument();
  });

  it("disables Approve while no account is on file, as it does in an outage", async () => {
    const id = await seed_reg({ ...ALL_FIELDS, o_bank_id: null });

    const screen = await render_review_live(id);

    await expect.element(screen.getByText("Test Org")).toBeInTheDocument();
    await expect
      .element(screen.getByRole("link", { name: /approve/i }))
      .toHaveAttribute("aria-disabled", "true");
    await expect
      .element(screen.getByRole("link", { name: /reject/i }))
      .not.toHaveAttribute("aria-disabled", "true");
  });
});

describe("manual wire", () => {
  const STATEMENT = "r2://private/docs/u1/statement.pdf";
  const CONFIRMED: IWireDetails = {
    account_holder: "Test Org",
    bank_country: "Bangladesh",
    currency: "BDT",
    bank_name: "BRAC Bank",
    bank_code: "BRAKBDDH",
    account_number: "1501202033445566",
    holder_address: "12 Lake Road, Dhaka",
  };
  const NO_BANK = { o_bank_id: null, o_bank_statement: null };
  const DRAFT = { ...ALL_FIELDS, ...NO_BANK, status: "01" as const };

  const seed_wire = async (
    reg: Partial<typeof registrations.$inferInsert> = {},
    wire: Partial<typeof registration_wire_details.$inferInsert> = {}
  ) => {
    const at = "2026-12-30T00:00:00.000Z";
    const id = await seed_reg({
      ...ALL_FIELDS,
      ...NO_BANK,
      payout_method: "manual_wire",
      wire_confirmed_at: at,
      ...reg,
    });
    await test_db.current!.db.insert(registration_wire_details).values({
      registration_id: id,
      statement_url: STATEMENT,
      read: CONFIRMED,
      read_at: at,
      name_sent: "Test Org",
      name_matches: true,
      confirmed: CONFIRMED,
      ...wire,
    });
    return id;
  };

  const mark = (screen: Awaited<ReturnType<typeof render>>) =>
    screen.getByRole("button", { name: "Mark as manual wire" });

  it("staff mark an application with nothing on file, once they confirm, and can switch it back", async () => {
    const id = await seed_reg(DRAFT);
    const screen = await render_review_live(id);
    const title = screen.getByText("Banking details");

    await expect.element(title).toBeVisible();
    await mark(screen).click();
    const dialog = screen.getByRole("dialog");
    await expect
      .element(
        dialog.getByText(
          "The applicant will only need to upload a bank statement."
        )
      )
      .toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(screen.getByText("Manual wire", { exact: true }).query()).toBeNull();

    await mark(screen).click();
    await dialog.getByRole("button", { name: "Mark as manual wire" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    await expect
      .element(screen.getByText("Waiting for the applicant"))
      .toBeVisible();
    await expect.element(title).toHaveFocus();

    await screen.getByRole("button", { name: "Switch back to Wise" }).click();
    await expect.element(mark(screen)).toHaveFocus();
    expect(screen.getByText("Waiting for the applicant").query()).toBeNull();
  });

  it("keeps the pressed button busy until the page shows the new method, both ways", async () => {
    const id = await seed_reg(DRAFT);
    let held: Promise<void> | undefined;
    let release = () => {};
    const hold = () => {
      held = new Promise((r) => {
        release = r;
      });
    };
    const server_loader = vi.fn<LoaderFunction>(async (args) => {
      await held;
      return review_loader(args as any);
    });
    const screen = await render_review_live(id, {
      search: VIEW,
      server_loader,
    });
    const dialog = screen.getByRole("dialog");
    const pressed = screen.getByRole("button", { name: "Submitting..." });

    await mark(screen).click();
    hold();
    await dialog.getByRole("button", { name: "Mark as manual wire" }).click();
    // saved, and the page's reload is waiting for the server
    await vi.waitFor(() => expect(server_loader).toHaveBeenCalledTimes(2));
    await settle_frames();
    await expect.element(pressed).toHaveAttribute("aria-busy", "true");
    await expect
      .element(dialog.getByRole("button", { name: "Cancel" }))
      .toBeDisabled();
    release();
    await expect.element(dialog).not.toBeInTheDocument();
    await expect
      .element(screen.getByText("Waiting for the applicant"))
      .toBeVisible();

    hold();
    await screen.getByRole("button", { name: "Switch back to Wise" }).click();
    await vi.waitFor(() => expect(server_loader).toHaveBeenCalledTimes(3));
    await settle_frames();
    await expect.element(pressed).toHaveAttribute("aria-busy", "true");
    release();
    await expect.element(mark(screen)).toBeVisible();
    expect(screen.getByText("Waiting for the applicant").query()).toBeNull();
  });

  it("marks a rejected application, saying its saved bank will no longer be used", async () => {
    const id = await seed_reg({ ...ALL_FIELDS, status: "04" });
    const screen = await render_review_live(id);

    await mark(screen).click();
    await expect
      .element(screen.getByText(/saved bank details will no longer be used/))
      .toBeVisible();

    const dialog = screen.getByRole("dialog");
    await dialog.getByRole("button", { name: "Mark as manual wire" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    await expect
      .element(screen.getByText("Waiting for the applicant"))
      .toBeVisible();
    expect(await reg_get(id)).toMatchObject({
      payout_method: "manual_wire",
      status: "04",
    });
  });

  it("marking again after switching back brings the confirmed statement back", async () => {
    const id = await seed_wire({
      status: "01",
      o_stripe_account_id: "acct_only123",
    });
    const screen = await render_review_live(id);

    await screen
      .getByRole("button", { name: "Switch back to Stripe only" })
      .click();
    await mark(screen).click();
    const dialog = screen.getByRole("dialog");
    await expect
      .element(
        dialog.getByText(/Their confirmed bank statement will be used again\./)
      )
      .toBeVisible();
    await dialog.getByRole("button", { name: "Mark as manual wire" }).click();

    await expect.element(dialog).not.toBeInTheDocument();
    await expect
      .element(screen.getByText(CONFIRMED.account_number))
      .toBeVisible();
  });

  it("doesn't mark an application submitted meanwhile, and says so", async () => {
    const id = await seed_reg(DRAFT);
    const screen = await render_review_live(id);
    await mark(screen).click();
    await test_db.current!.db.update(registrations).set({ status: "02" });

    const dialog = screen.getByRole("dialog");
    await dialog.getByRole("button", { name: "Mark as manual wire" }).click();

    await expect
      .element(dialog.getByText(/has submitted this application/))
      .toBeVisible();
    expect((await reg_get(id))?.payout_method).toBe("wise");
  });

  it.each(["02", "03"] as const)(
    "offers no switch on an application at %s",
    async (status) => {
      const id = await seed_wire({ status });
      const screen = await render_review_live(id);

      await expect.element(screen.getByText("BRAC Bank")).toBeVisible();
      expect(
        screen.getByRole("button", { name: /manual wire|switch back/i }).query()
      ).toBeNull();
    }
  );

  it("shows the confirmed details, and approval says it sends no money", async () => {
    await seed_user();
    const id = await seed_wire();
    const screen = await render_review_live(id);

    await expect
      .element(screen.getByText("Statement, confirmed by the applicant"))
      .toBeVisible();
    await expect
      .element(screen.getByText(CONFIRMED.account_number))
      .toBeVisible();
    await expect.element(screen.getByText("SWIFT code")).toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: /statement\.pdf/ }))
      .toHaveAttribute("href", doc_href(STATEMENT));
    expect(
      screen.getByText(/corrected|name differs|stripe disconnected/i).query()
    ).toBeNull();

    await screen.getByRole("link", { name: /approve/i }).click();
    await expect
      .element(screen.getByText(/no money is sent when you approve/i))
      .toBeVisible();
  });

  it("points out a value the applicant changed, and a holder that isn't the organization", async () => {
    const id = await seed_wire(
      {},
      {
        read: { ...CONFIRMED, account_number: "1501202033445560" },
        confirmed: { ...CONFIRMED, account_holder: "Rahim Uddin" },
        name_matches: false,
      }
    );
    const screen = await render_review_live(id);

    await expect.element(screen.getByText("Corrected")).toBeVisible();
    await expect
      .element(screen.getByText("Read from the statement as 1501202033445560"))
      .toBeVisible();
    await expect.element(screen.getByText("Name differs")).toBeVisible();
    await expect
      .element(screen.getByText("Organization name: Test Org"))
      .toBeVisible();
  });

  it("labels a fiscally sponsored project's person holder as Expected holder, not Organization name", async () => {
    const id = await seed_wire(
      {
        o_type: "us-model-c",
        o_payout_holder_type: "person",
        o_payout_holder_name: "Maria Santos",
      },
      {
        confirmed: { ...CONFIRMED, account_holder: "Rahim Uddin" },
        name_sent: "Maria Santos",
        name_matches: false,
      }
    );
    const screen = await render_review_live(id);

    await expect.element(screen.getByText("Name differs")).toBeVisible();
    await expect
      .element(screen.getByText("Expected holder: Maria Santos"))
      .toBeVisible();
    expect(
      screen.getByText(/Organization name: Maria Santos/).query()
    ).toBeNull();
  });

  it("says the applicant typed the details of a statement that wasn't read", async () => {
    const id = await seed_wire(
      {},
      { read: null, name_sent: null, name_matches: null }
    );
    const screen = await render_review_live(id);

    await expect
      .element(screen.getByText("Typed by the applicant"))
      .toBeVisible();
    expect(screen.getByText("Corrected").query()).toBeNull();
  });

  it("keeps a connected Stripe account in view beside the wire", async () => {
    const id = await seed_wire({ o_stripe_account_id: "acct_only123" });
    const screen = await render_review_live(id);

    await expect.element(screen.getByText("acct_only123")).toBeVisible();
    expect(screen.getByText(/stripe only/i).query()).toBeNull();
  });
});

describe("stripe-only application", () => {
  it("says it is stripe-only, shows the stripe account, and allows Approve", async () => {
    const id = await seed_reg({
      ...ALL_FIELDS,
      o_bank_id: null,
      o_bank_statement: null,
      o_stripe_account_id: "acct_only123",
    });
    vi.mocked(wise.v2_account).mockClear();

    const screen = await render_review_live(id);

    await expect.element(screen.getByText("Test Org")).toBeInTheDocument();
    await expect.element(screen.getByText(/stripe only/i)).toBeInTheDocument();
    await expect
      .element(screen.getByText("acct_only123", { exact: true }))
      .toBeInTheDocument();
    await expect
      .element(screen.getByText(/banking details/i))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("link", { name: /approve/i }))
      .not.toHaveAttribute("aria-disabled", "true");
    expect(wise.v2_account).not.toHaveBeenCalled();
  });

  it("the approve dialog says there is no bank, not that a bank gets paid", async () => {
    const id = await seed_reg({
      ...ALL_FIELDS,
      o_bank_id: null,
      o_bank_statement: null,
      o_stripe_account_id: "acct_only123",
    });
    const screen = await render_review_live(id);

    await screen.getByRole("link", { name: /approve/i }).click();
    await expect
      .element(screen.getByText(/Stripe account and no bank account/i))
      .toBeInTheDocument();
    await expect
      .element(screen.getByText(/newly linked bank account/i))
      .not.toBeInTheDocument();
  });

  it("says why Approve is off once its stripe account was disconnected in review", async () => {
    const id = await seed_reg({
      ...ALL_FIELDS,
      o_bank_id: null,
      o_bank_statement: null,
      o_stripe_account_id: null,
    });

    const screen = await render_review_live(id);

    await expect
      .element(screen.getByText("None on file (Stripe disconnected)"))
      .toBeInTheDocument();
    await expect
      .element(screen.getByText(/Reject it so the applicant can add/))
      .toBeInTheDocument();
    await expect
      .element(screen.getByRole("link", { name: /approve/i }))
      .toHaveAttribute("aria-disabled", "true");
    await expect
      .element(screen.getByRole("link", { name: /reject/i }))
      .not.toHaveAttribute("aria-disabled", "true");
  });

  it("keeps Approve off for a bank plus a stripe account while wise is down", async () => {
    const id = await seed_reg({
      ...ALL_FIELDS,
      o_stripe_account_id: "acct_both123",
    });
    vi.mocked(wise.v2_account).mockRejectedValueOnce("wise is down");

    const screen = await render_review_live(id);

    await expect.element(screen.getByText("Test Org")).toBeInTheDocument();
    await expect
      .element(screen.getByRole("link", { name: /approve/i }))
      .toHaveAttribute("aria-disabled", "true");
  });

  it.each(["03", "04"] as const)(
    "keeps Approve off for a stripe-only application already decided (%s)",
    async (status) => {
      const id = await seed_reg({
        ...ALL_FIELDS,
        status,
        o_bank_id: null,
        o_bank_statement: null,
        o_stripe_account_id: "acct_only123",
      });

      const screen = await render_review_live(id);

      await expect.element(screen.getByText("Test Org")).toBeInTheDocument();
      await expect
        .element(screen.getByRole("link", { name: /approve/i }))
        .toHaveAttribute("aria-disabled", "true");
    }
  );
});

describe("u.s. fiscal sponsorship applications", () => {
  const ATTACHMENT_A = {
    o_legal_entity_type: "Unincorporated association",
    o_jurisdiction: "California",
    o_project_name: "Westside Rent Relief",
    o_project_purpose: "Keep tenants housed",
    o_project_activities: "Rent grants",
    o_project_locations: "Los Angeles",
    o_results_publication: "A yearly report",
    o_fsa_signed_doc_url: "https://example.com/signed.pdf",
  };

  const SENT = "2026-12-23T10:00:00.000Z";

  it.each([
    ["to send", null, ""],
    ["to send again", SENT, " again"],
  ])(
    "offers each unsigned document %s, and holds Approve",
    async (_, sent_at, again) => {
      const id = await seed_reg({
        ...ALL_FIELDS,
        ...ATTACHMENT_A,
        o_type: "us-model-c",
        o_fsa_signed_doc_url: null,
        w9_sent_at: sent_at,
        fsa_released_at: sent_at,
      });
      const screen = await render_review(id);

      for (const [name, verdict] of [
        [`Send W-9${again}`, "send-w9"],
        [`Send agreement${again}`, "send-fsa"],
      ]) {
        const send = screen.getByRole("link", { name, exact: true });
        await expect
          .element(send)
          .toHaveAttribute("href", `/platform/applications/${id}/${verdict}`);
        await expect.element(send).not.toHaveAttribute("aria-disabled", "true");
      }
      await expect
        .element(screen.getByRole("link", { name: "Approve" }))
        .toHaveAttribute("aria-disabled", "true");
      await expect
        .element(screen.getByRole("link", { name: "Reject" }))
        .not.toHaveAttribute("aria-disabled", "true");
      expect(screen.getByText("Waiting for signature").elements()).toHaveLength(
        sent_at ? 1 : 0
      );
    }
  );

  it("opens Approve once every document is signed", async () => {
    const id = await seed_reg({
      ...ALL_FIELDS,
      ...ATTACHMENT_A,
      o_type: "us-model-c",
      w9_sent_at: SENT,
      o_w9_doc_eid: "w9-group-1",
      fsa_released_at: SENT,
    });
    const screen = await render_review(id);

    await expect.element(screen.getByText("Ready to approve")).toBeVisible();
    const approve = screen.getByRole("link", { name: "Approve" });
    await expect
      .element(approve)
      .toHaveAttribute("href", `/platform/applications/${id}/approved`);
    await expect.element(approve).not.toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("link", { name: /^Send/ }).query()).toBeNull();
  });

  it("holds back the documents while there is nothing to pay out to", async () => {
    const id = await seed_reg({
      ...ALL_FIELDS,
      o_type: "us-model-c",
      o_bank_id: null,
      o_bank_statement: null,
    });
    const screen = await render_review_live(id);

    for (const name of ["Send W-9", "Send agreement"]) {
      await expect
        .element(screen.getByRole("link", { name }))
        .toHaveAttribute("aria-disabled", "true");
    }
  });

  it("confirms the document was sent, not that a review was submitted", async () => {
    const id = await seed_reg({
      ...ALL_FIELDS,
      o_type: "us-model-c",
      fsa_released_at: "2026-12-23T10:00:00.000Z",
    });
    const screen = await render_review_from_list(id, "/success");
    await expect
      .element(screen.getByRole("dialog").getByText("Document sent"))
      .toBeVisible();
  });

  it("path b: shows its w-9, a government id per person, attachment a and whose name the account is in", async () => {
    await seed_user();
    set_authed();
    const id = await seed_reg({
      ...ALL_FIELDS,
      ...ATTACHMENT_A,
      o_type: "us-model-c",
      o_ein: null,
      o_responsible_individuals: [
        {
          name: "Maria Lopez",
          role: "Organizer",
          email: "maria@example.com",
          id_doc: "r2://private/docs/u/maria-id.jpg",
        },
        {
          name: "Daniel Okafor",
          role: "Treasurer",
          email: "d@example.com",
          id_doc: "r2://private/docs/u/okafor-passport.pdf",
        },
      ],
      o_w9_doc_eid: "w9-group-1",
      o_budget_amount: 48000,
      o_budget_costs: "Rent help $30,000",
      o_name: "Maria Lopez",
      o_payout_holder_type: "person",
      o_payout_holder_name: "Maria Lopez",
    });
    const screen = await render_review(id);

    await expect
      .element(screen.getByText(/U\.S\. individual, unincorporated group/))
      .toBeVisible();
    const w9 = screen.getByRole("link", { name: "Open W-9" });
    await expect
      .element(w9)
      .toHaveAttribute("href", "/api/anvil-doc/w9-group-1");
    await expect.element(w9).toHaveAttribute("target", "_blank");
    for (const doc of ["maria-id.jpg", "okafor-passport.pdf"]) {
      await expect
        .element(screen.getByRole("link", { name: new RegExp(doc) }))
        .toHaveAttribute("target", "_blank");
    }
    await expect.element(screen.getByText("None given")).toBeVisible();
    await expect.element(screen.getByText("Attachment A")).toBeVisible();
    await expect.element(screen.getByText("$48,000 USD")).toBeVisible();
    await expect.element(screen.getByText("Rent help $30,000")).toBeVisible();
    await expect
      .element(screen.getByText("Westside Rent Relief"))
      .toBeVisible();
    await expect
      .element(screen.getByText("Account must be in the name of"))
      .toBeVisible();
    await expect
      .element(screen.getByText("Responsible individual", { exact: true }))
      .toBeVisible();
    // the payout provider's own holder name, to compare with the required one
    await expect
      .element(screen.getByText("Name on the bank account"))
      .toBeVisible();
    await expect
      .element(screen.getByRole("definition").filter({ hasText: "Test Org" }))
      .toBeVisible();
  });

  it("path b: shows the grantee's legal name as the account name", async () => {
    await seed_user();
    set_authed();
    const id = await seed_reg({
      ...ALL_FIELDS,
      ...ATTACHMENT_A,
      o_type: "us-model-c",
      o_legal_entity_type: "Corporation",
      o_legal_name: "River Services Inc.",
      o_payout_holder_type: "grantee",
    });
    const screen = await render_review(id);
    const account = screen
      .getByRole("definition")
      .filter({ hasText: "Legal name on the agreement" });
    await expect.element(account).toMatchTextContent("River Services Inc.");
  });

  it.each([
    ["a stripe-only payout", "acct_only123", /stripe only/i],
    ["no payout on file", null, "None on file (Stripe disconnected)"],
  ])(
    "path b: shows whose name the account must be in with %s",
    async (_, o_stripe_account_id, payout) => {
      const id = await seed_reg({
        ...ALL_FIELDS,
        o_type: "us-model-c",
        o_ein: null,
        o_bank_id: null,
        o_bank_statement: null,
        o_stripe_account_id,
        o_payout_holder_type: "person",
        o_payout_holder_name: "Maria Lopez",
      });
      const screen = await render_review_live(id);

      await expect.element(screen.getByText(payout)).toBeInTheDocument();
      await expect
        .element(screen.getByText("Account must be in the name of"))
        .toBeVisible();
      await expect.element(screen.getByText("Maria Lopez")).toBeVisible();
    }
  );

  it("international: shows its registration number once", async () => {
    const id = await seed_reg({
      ...ALL_FIELDS,
      o_type: "other",
      o_hq_country: "Kenya",
      o_ein: null,
      o_registration_number: "kn-555",
    });
    const screen = await render_review(id);

    await expect.element(screen.getByText("Registration No.")).toBeVisible();
    await expect
      .element(screen.getByText("kn-555", { exact: true }))
      .toBeVisible();
    expect(screen.getByText("EIN or registration number").query()).toBeNull();
  });

  it("path a: shows its corporation documents, its ein and its typed attachment a", async () => {
    await seed_user();
    set_authed();
    const id = await seed_reg({
      ...ALL_FIELDS,
      ...ATTACHMENT_A,
      o_type: "us-npo-no-irs-letter",
      o_legal_entity_type: "Nonprofit corporation",
      o_jurisdiction: "Delaware",
      o_incorporation_state: "Delaware",
      o_articles_of_incorporation: "r2://private/docs/u/articles.pdf",
      o_good_standing_cert: "r2://private/docs/u/good-standing.pdf",
      o_ein_letter: "r2://private/docs/u/cp575.pdf",
      o_project_budget_summary: "$120,000 for food",
      o_project_individuals: "Renee Whitfield, executive director",
    });
    const screen = await render_review(id);

    await expect
      .element(
        screen.getByText("U.S. nonprofit corporation without 501(c)(3) status")
      )
      .toBeVisible();
    await expect
      .element(screen.getByText("Nonprofit registration doc"))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByText("Registration No."))
      .not.toBeInTheDocument();
    for (const doc of ["articles.pdf", "good-standing.pdf", "cp575.pdf"]) {
      await expect
        .element(screen.getByRole("link", { name: new RegExp(doc) }))
        .toHaveAttribute("target", "_blank");
    }
    await expect
      .element(screen.getByText("State of incorporation"))
      .toBeVisible();
    await expect
      .element(screen.getByText("123456789", { exact: true }))
      .toBeVisible();
    expect(screen.getByText("EIN or registration number").query()).toBeNull();
    await expect.element(screen.getByText("$120,000 for food")).toBeVisible();
    await expect
      .element(screen.getByText("Renee Whitfield, executive director"))
      .toBeVisible();
    expect(
      screen.getByText("Account must be in the name of").query()
    ).toBeNull();
  });
});

describe("inspect application link", () => {
  it.each([
    ["an incomplete", "01"],
    ["an under-review", "02"],
    ["a rejected", "04"],
  ] as const)(
    "links %s application to its registration steps",
    async (_, status) => {
      const id = await seed_reg({
        status,
        ...(status === "04" && { status_rejected_reason: "missing docs" }),
      });
      const screen = await render_review(id);

      const link = screen.getByRole("link", { name: "Inspect application" });
      await expect.element(link).toBeVisible();
      await expect.element(link).toHaveAttribute("href", `/register/${id}`);
    }
  );

  it("links Inspect application at both desktop and mobile widths", async () => {
    const id = await seed_reg({ status: "01" });
    try {
      await page.viewport(1440, 900);
      const screen = await render_review(id);
      const desktop_link = screen.getByRole("link", {
        name: "Inspect application",
      });
      await expect.element(desktop_link).toBeVisible();
      await expect
        .element(desktop_link)
        .toHaveAttribute("href", `/register/${id}`);

      await page.viewport(375, 812);
      const mobile_link = screen.getByRole("link", {
        name: "Inspect application",
      });
      await expect.element(mobile_link).toBeVisible();
      await expect
        .element(mobile_link)
        .toHaveAttribute("href", `/register/${id}`);
    } finally {
      await reset_viewport();
    }
  });

  it("omits Inspect application on an approved application", async () => {
    const id = await seed_reg({
      status: "03",
      status_approved_npo_id: 99,
    });
    const screen = await render_review(id);

    await expect
      .element(screen.getByRole("link", { name: /Endowment ID: 99/ }))
      .toBeVisible();
    expect(
      screen.getByRole("link", { name: "Inspect application" }).query()
    ).toBeNull();
  });

  it("shows N/A instead of null for an incomplete application with no contact or org name yet", async () => {
    const id = await seed_reg({
      status: "01",
      o_name: null,
      r_first_name: null,
      r_last_name: null,
    });
    const screen = await render_review(id);

    await expect
      .element(screen.getByRole("heading", { level: 1 }))
      .toHaveTextContent("Application review");
    let contact_dd = screen
      .getByText("Contact name", { exact: true })
      .element().nextElementSibling;
    while (contact_dd && contact_dd.tagName !== "DD") {
      contact_dd = contact_dd.nextElementSibling;
    }
    expect(contact_dd?.textContent).toBe("N/A");
    expect(screen.getByText(/null/).query()).toBeNull();
  });

  it("formats the document title with or without an organization name", () => {
    const with_name = meta({
      loaderData: { reg: { o_name: "RISE Foundation" } },
    } as any);
    const without_name = meta({
      loaderData: { reg: { o_name: null } },
    } as any);

    expect(with_name).toContainEqual({
      title: "Application review - RISE Foundation",
    });
    expect(without_name).toContainEqual({ title: "Application review" });
  });
});
