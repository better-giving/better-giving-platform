import { AskHost } from "@better-giving/ui";
import { eq } from "drizzle-orm";
import {
  createRoutesStub,
  isRouteErrorResponse,
  Outlet,
  useMatches,
  useRouteError,
} from "react-router";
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
import { cleanup, render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";
import {
  registration_wire_details,
  registrations,
} from "$/pg/schema/registration";
import type { TestDb } from "$/pg/test-utils/pglite";

// --- mocks (hoisted) ---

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

vi.mock("$/kit/queue", () => ({
  enqueue: vi.fn(async () => {}),
  don_dist: vi.fn(),
}));

vi.mock("#/.server/auth", async () =>
  (await import("$/auth/test-utils")).make_auth_mock({
    session: true,
    user_ctx: true,
  })
);

// stripe's live answer for a linked account
const account_status_live = vi.hoisted(() => vi.fn());
vi.mock("$/stripe-connect/sync", () => ({ account_status_live }));

// the step hands `BankDetails` an `onSubmit` and owns no error surface of its
// own — the wiring under test is what the step does with the result, so the
// form itself stands in as a button that fires the callback.
const bank_statement = vi.hoisted(() => ({
  url: "r2://private/docs/test-user-id/bank.pdf",
}));

vi.mock("#/components/bank-details", () => ({
  BankDetails: ({ onSubmit, is_loading, first_field_ref }: any) => (
    <button
      ref={first_field_ref}
      type="button"
      disabled={is_loading}
      onClick={() =>
        onSubmit(
          { id: 999, currency: "usd", details: { accountNumber: "12345678" } },
          bank_statement.url
        )
      }
    >
      submit bank details
    </button>
  ),
}));

const upload_file = vi.hoisted(() => vi.fn());
vi.mock("#/helpers/upload-file", () => ({ uploadFile: upload_file }));

const read_statement = vi.hoisted(() => vi.fn());
vi.mock("$/read-statement", () => ({ read_statement }));

// --- imports (after mocks hoisted) ---

import { get_session } from "#/.server/auth";
import { doc_href } from "@/docs";
import type { IWireDetails, IWireRead } from "@/reg/wire";
import { reg_put } from "$/pg/queries/registration";
import { create_test_db } from "$/pg/test-utils/pglite";
import Banking, { action, loader } from "./route";

const mock_get_session = vi.mocked(get_session);
const TEST_EMAIL = "test@example.com";

// --- setup ---

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  await cleanup();
  posts.length = 0;
  await test_db.current!.db.delete(registrations);
  bank_statement.url = "r2://private/docs/test-user-id/bank.pdf";
  account_status_live.mockReset();
  upload_file.mockReset();
  read_statement.mockReset();
  mock_get_session.mockReset();
  mock_get_session.mockResolvedValue({
    user: {
      id: "test-user-id",
      email: TEST_EMAIL,
      role: null,
      name: TEST_EMAIL,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      first_name: "Test",
      last_name: "User",
    } as any,
  });
});

// --- helpers ---

// the first screen collects org type + identity; contact + org details are what
// `Progress` reads to put the applicant on step 4
const STEP_4_FIELDS = {
  r_first_name: "Jane",
  r_last_name: "Doe",
  r_contact_number: "1234567890",
  o_name: "Test Org",
  r_org_role: "ceo",
  rm: "search-engines",
  o_website: "https://example.com",
  o_designation: "Charity",
} as const;

async function seed_step_4() {
  const id = await reg_put({
    r_id: TEST_EMAIL,
    o_type: "501c3",
    o_ein: "123456789",
    o_hq_country: "United States",
  });
  await test_db
    .current!.db.update(registrations)
    .set(STEP_4_FIELDS)
    .where(eq(registrations.id, id));
  return id;
}

async function save_bank(
  id: string,
  extra: { o_stripe_account_id?: string } = {}
) {
  await test_db
    .current!.db.update(registrations)
    .set({
      o_bank_id: "999",
      o_bank_statement: "r2://private/docs/test-user-id/bank.pdf",
      ...extra,
    })
    .where(eq(registrations.id, id));
}

/** the statement the step was last loaded with, which the page doesn't show
 * while another one uploads */
function LoadedStatement() {
  const step = useMatches().at(-1)?.loaderData as
    | { wire?: { wire: { statement_url: string } | null } | null }
    | undefined;
  return (
    <span
      hidden
      data-testid="loaded-statement"
      data-url={step?.wire?.wire?.statement_url}
    />
  );
}

/** the step's action calls, in the order posted */
const posts: unknown[] = [];

function Refused() {
  const error = useRouteError();
  return (
    <p>{isRouteErrorResponse(error) ? `refused ${error.status}` : "crashed"}</p>
  );
}

function render_step_4(id: string, search = "") {
  const Stub = createRoutesStub([
    {
      path: "/register/:reg_id",
      // the step's failure prompt is raised through `ask`, which mounts at
      // `AskHost`. it goes on the layout rather than around the step, whose
      // component takes `loaderData` as a prop.
      Component: () => (
        <>
          <Outlet />
          <AskHost />
          <LoadedStatement />
        </>
      ),
      HydrateFallback: () => null,
      children: [
        {
          path: "4",
          Component: Banking,
          loader: loader as any,
          action: (args: any) => {
            const done = action(args);
            posts.push(done);
            return done;
          },
          ErrorBoundary: Refused,
        },
        { path: "5", Component: () => <p>summary</p> },
        { path: "2", Component: () => <p>org details</p> },
      ],
    },
  ]);
  return render(<Stub initialEntries={[`/register/${id}/4${search}`]} />);
}

type TScreen = Awaited<ReturnType<typeof render_step_4>>;

const radio = (screen: TScreen, name: "Bank" | "Stripe") =>
  screen.getByRole("radio", { name, exact: true });
const continue_link = (screen: TScreen) =>
  screen.getByRole("link", { name: "Continue", exact: true });
const saved_bank = (screen: TScreen) =>
  screen.getByRole("region", { name: "Bank payout", exact: true });
const stripe_card = (screen: TScreen) =>
  screen.getByRole("region", { name: "Stripe account" });
const submit_bank = (screen: TScreen) =>
  screen.getByRole("button", { name: /submit bank details/i });

const link_stripe = (id: string) =>
  test_db
    .current!.db.update(registrations)
    .set({ o_stripe_account_id: "acct_123" })
    .where(eq(registrations.id, id));

const set_method = (id: string, payout_method: "wise" | "manual_wire") =>
  test_db
    .current!.db.update(registrations)
    .set({ payout_method })
    .where(eq(registrations.id, id));

const wire_heading = (screen: TScreen) =>
  screen.getByRole("heading", { name: "Tell us where to send your grants" });

/** the payout provider is never named to the nonprofit */
const expect_no_wise = (screen: TScreen) =>
  expect(screen.container.textContent).not.toMatch(/\bwise\b|money-transfer/i);

// --- tests ---

describe("registration step 4: choose how you get paid", () => {
  it("starts with nothing chosen, and a saved bank lets the applicant continue", async () => {
    const id = await seed_step_4();
    const screen = await render_step_4(id);

    await expect
      .element(screen.getByRole("heading", { name: "Choose how you get paid" }))
      .toBeVisible();
    await expect.element(radio(screen, "Bank")).not.toBeChecked();
    await expect.element(radio(screen, "Stripe")).not.toBeChecked();
    await expect
      .element(continue_link(screen))
      .toHaveAttribute("aria-disabled", "true");
    await expect
      .element(screen.getByText("Choose an option to continue."))
      .toBeVisible();
    expect(submit_bank(screen).query()).toBeNull();
    expect_no_wise(screen);

    await screen.getByText("Bank", { exact: true }).click();
    await submit_bank(screen).click();

    // a saved bank comes back to this step, not on to the summary
    await expect
      .element(saved_bank(screen).getByText("Saved", { exact: true }))
      .toBeVisible();
    await expect
      .element(
        screen.getByRole("heading", { name: "Bank payout", exact: true })
      )
      .toHaveFocus();
    await expect.element(radio(screen, "Bank")).toBeChecked();
    expect_no_wise(screen);
    await continue_link(screen).click();
    await expect.element(screen.getByText(/summary/i)).toBeVisible();
  }, 30_000);

  it("shows a bank saved on arrival as chosen, and offers stripe beside it", async () => {
    const id = await seed_step_4();
    await save_bank(id);
    const screen = await render_step_4(id);

    await expect.element(radio(screen, "Bank")).toBeChecked();
    const bank = saved_bank(screen);
    await expect.element(bank.getByText("999", { exact: true })).toBeVisible();
    await expect
      .element(bank.getByRole("link", { name: "Bank statement" }))
      .toHaveAttribute(
        "href",
        doc_href("r2://private/docs/test-user-id/bank.pdf")
      );
    await expect
      .element(
        screen.getByRole("heading", { name: "Bank payout", exact: true })
      )
      .not.toHaveFocus();
    await expect
      .element(continue_link(screen))
      .not.toHaveAttribute("aria-disabled", "true");
    expect_no_wise(screen);

    await screen.getByText("Stripe", { exact: true }).click();
    await expect
      .element(
        stripe_card(screen).getByRole("link", { name: "Connect Stripe" })
      )
      .toHaveAttribute(
        "href",
        `/api/stripe-connect/start?kind=reg&reg_id=${id}`
      );
    // the bank still finishes the step
    await expect
      .element(continue_link(screen))
      .not.toHaveAttribute("aria-disabled", "true");
    expect(account_status_live).not.toHaveBeenCalled();
  }, 30_000);

  it("shows a connected but unfinished stripe account as chosen", async () => {
    account_status_live.mockResolvedValue("incomplete");
    const id = await seed_step_4();
    await link_stripe(id);
    const screen = await render_step_4(id);

    await expect.element(radio(screen, "Stripe")).toBeChecked();
    await expect
      .element(
        screen.getByText(
          "Your Stripe account is connected. You can continue now."
        )
      )
      .toBeVisible();
    await expect
      .element(
        stripe_card(screen).getByText("Finish setup on Stripe", { exact: true })
      )
      .toBeVisible();
    await expect
      .element(
        stripe_card(screen).getByText(
          /card, bank and wallet donations are held too/
        )
      )
      .toBeVisible();
    expect(account_status_live).toHaveBeenCalledWith("acct_123");
    expect_no_wise(screen);
    await continue_link(screen).click();
    await expect.element(screen.getByText(/summary/i)).toBeVisible();
  }, 30_000);

  it("shows a ready stripe account as chosen", async () => {
    account_status_live.mockResolvedValue("ready");
    const id = await seed_step_4();
    await link_stripe(id);
    const screen = await render_step_4(id);

    await expect.element(radio(screen, "Stripe")).toBeChecked();
    await expect
      .element(
        stripe_card(screen).getByText(
          "Ready to receive card, bank and wallet donations"
        )
      )
      .toBeVisible();
    // no standing band: only a connect that just landed says it
    expect(
      stripe_card(screen).getByText("Your Stripe account is connected.").query()
    ).toBeNull();
    // `brief`: the option row above says where donations go, so the card
    // repeats none of the full-body paragraph
    expect(stripe_card(screen).element().textContent).not.toMatch(
      /Apple Pay|as each donation's own transfer|What Stripe pays on/
    );
    await expect
      .element(continue_link(screen))
      .not.toHaveAttribute("aria-disabled", "true");
    expect_no_wise(screen);
  }, 30_000);

  it("an unfinished stripe account beside a saved bank: no standing band, only the finish-setup line", async () => {
    account_status_live.mockResolvedValue("incomplete");
    const id = await seed_step_4();
    await save_bank(id, { o_stripe_account_id: "acct_123" });
    const screen = await render_step_4(id);

    await expect.element(radio(screen, "Bank")).toBeChecked();
    await screen.getByText("Stripe", { exact: true }).click();
    await expect
      .element(
        stripe_card(screen).getByText(
          "Stripe needs a few more details before it can receive donations. Finish setup on Stripe, in your Stripe dashboard.",
          { exact: true }
        )
      )
      .toBeVisible();
    // the band's wording is for a nonprofit with no bank to fall back on
    expect(stripe_card(screen).element().textContent).not.toMatch(
      /are held too|Stripe hasn't finished setting it up/
    );
  }, 30_000);

  it("shows the bank as chosen when both are saved, with stripe a press away", async () => {
    account_status_live.mockResolvedValue("ready");
    const id = await seed_step_4();
    await save_bank(id, { o_stripe_account_id: "acct_123" });
    const screen = await render_step_4(id);

    await expect.element(radio(screen, "Bank")).toBeChecked();
    await expect.element(saved_bank(screen)).toBeVisible();
    await screen.getByText("Stripe", { exact: true }).click();
    await expect
      .element(
        stripe_card(screen).getByText(
          "Ready to receive card, bank and wallet donations"
        )
      )
      .toBeVisible();
  }, 30_000);

  it("asks for stripe before Continue opens when stripe is chosen and nothing is set up", async () => {
    const id = await seed_step_4();
    const screen = await render_step_4(id);

    await screen.getByText("Stripe", { exact: true }).click();
    await expect
      .element(
        stripe_card(screen).getByRole("link", { name: "Connect Stripe" })
      )
      .toBeVisible();
    await expect
      .element(continue_link(screen))
      .toHaveAttribute("aria-disabled", "true");
    await expect
      .element(screen.getByText("Connect Stripe to continue."))
      .toBeVisible();
  }, 30_000);

  describe("stripe connected, no bank", () => {
    it("lets the applicant finish without a bank, nudges toward one, and offers the skip only once the bank form is open", async () => {
      account_status_live.mockResolvedValue("ready");
      const id = await seed_step_4();
      await link_stripe(id);
      const screen = await render_step_4(id);

      await expect.element(radio(screen, "Stripe")).toBeChecked();
      await expect
        .element(continue_link(screen))
        .not.toHaveAttribute("aria-disabled", "true");
      await expect
        .element(screen.getByText(/want everything to pay out/i))
        .toBeVisible();
      expect(
        screen.getByText("Connect Stripe to continue.").query()
      ).toBeNull();

      // the skip link shows only while the bank form is open and none is saved
      expect(
        screen.getByRole("link", { name: /without a bank account/i }).query()
      ).toBeNull();

      // Bank opens its form; the link is then the way on that skips it
      await screen.getByText("Bank", { exact: true }).click();
      await expect.element(submit_bank(screen)).toBeVisible();
      await screen
        .getByRole("link", { name: /continue without a bank account/i })
        .click();
      await expect.element(screen.getByText(/summary/i)).toBeVisible();
    }, 30_000);

    it("a connected account that is not ready finishes the step too", async () => {
      account_status_live.mockResolvedValue("incomplete");
      const id = await seed_step_4();
      await link_stripe(id);
      const screen = await render_step_4(id);

      await screen.getByText("Stripe", { exact: true }).click();
      await expect
        .element(continue_link(screen))
        .not.toHaveAttribute("aria-disabled", "true");
    }, 30_000);
  });

  it("lands back on the stripe option after connecting, a saved bank or not", async () => {
    account_status_live.mockResolvedValue("ready");
    const id = await seed_step_4();
    await save_bank(id, { o_stripe_account_id: "acct_123" });
    const screen = await render_step_4(id, "?stripe_connect=connected");

    await expect.element(radio(screen, "Stripe")).toBeChecked();
    await expect
      .element(
        stripe_card(screen).getByText("Your Stripe account is connected.")
      )
      .toBeVisible();
  }, 30_000);

  it("shows how a failed connect attempt ended, on the stripe option", async () => {
    const id = await seed_step_4();
    const screen = await render_step_4(
      id,
      "?stripe_connect=error&stripe_connect_reason=expired"
    );

    await expect.element(radio(screen, "Stripe")).toBeChecked();
    await expect
      .element(screen.getByText("The link to Stripe timed out."))
      .toBeVisible();
  }, 30_000);

  it("shows no notice for a result the callback never sends", async () => {
    const id = await seed_step_4();
    await save_bank(id);
    const screen = await render_step_4(
      id,
      "?stripe_connect=error&stripe_connect_reason=made_up"
    );

    await expect.element(radio(screen, "Bank")).toBeChecked();
    await screen.getByText("Stripe", { exact: true }).click();
    const card = stripe_card(screen);
    await expect
      .element(card.getByText("Not connected", { exact: true }))
      .toBeVisible();
    expect(card.element().querySelector("[tabindex='-1']")).toBeNull();
  }, 30_000);

  describe("once the notice has shown", () => {
    const page_url = location.href;
    afterEach(() => history.replaceState(history.state, "", page_url));

    it("leaves the address bar, and the rest of the url stays", async () => {
      const returned = new URL(page_url);
      returned.searchParams.set("keep", "1");
      returned.searchParams.set("stripe_connect", "error");
      returned.searchParams.set("stripe_connect_reason", "expired");
      history.replaceState(history.state, "", returned);
      const id = await seed_step_4();
      await save_bank(id);
      const screen = await render_step_4(
        id,
        "?stripe_connect=error&stripe_connect_reason=expired"
      );

      const notice = screen.getByText("The link to Stripe timed out.");
      await expect.element(notice).toBeVisible();
      await vi.waitFor(() => {
        const q = new URL(location.href).searchParams;
        expect([...q.keys()]).not.toContain("stripe_connect");
        expect([...q.keys()]).not.toContain("stripe_connect_reason");
        expect(q.get("keep")).toBe("1");
      });
      // the router never navigated, so the band stays for the reader
      await expect.element(notice).toBeVisible();
    }, 30_000);
  });

  describe("changing a saved bank", () => {
    it("opens the form, and Cancel puts the saved bank back", async () => {
      const id = await seed_step_4();
      await save_bank(id);
      const screen = await render_step_4(id);

      await saved_bank(screen).getByRole("button", { name: "Change" }).click();
      await expect.element(submit_bank(screen)).toBeVisible();
      await screen.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect.element(saved_bank(screen)).toBeVisible();
    }, 30_000);

    it("moves focus into the form Change opens", async () => {
      const id = await seed_step_4();
      await save_bank(id);
      const screen = await render_step_4(id);

      await saved_bank(screen).getByRole("button", { name: "Change" }).click();
      // the stand-in carries the form's first-field ref
      await expect.element(submit_bank(screen)).toHaveFocus();
    }, 30_000);

    it("comes back to the saved bank with focus on it once a change lands", async () => {
      const id = await seed_step_4();
      await save_bank(id);
      bank_statement.url = "r2://private/docs/test-user-id/new.pdf";
      const screen = await render_step_4(id);

      await saved_bank(screen).getByRole("button", { name: "Change" }).click();
      await submit_bank(screen).click();

      await expect
        .element(
          saved_bank(screen).getByRole("link", { name: "Bank statement" })
        )
        .toHaveAttribute(
          "href",
          doc_href("r2://private/docs/test-user-id/new.pdf")
        );
      await expect
        .element(
          screen.getByRole("heading", { name: "Bank payout", exact: true })
        )
        .toHaveFocus();
      expect(screen.getByText(/summary/i).query()).toBeNull();
    }, 30_000);

    it("still counts the saved bank while its form is open", async () => {
      const id = await seed_step_4();
      await save_bank(id);
      const screen = await render_step_4(id);

      await saved_bank(screen).getByRole("button", { name: "Change" }).click();
      await expect.element(submit_bank(screen)).toBeVisible();
      await screen.getByText("Stripe", { exact: true }).click();
      await expect
        .element(continue_link(screen))
        .not.toHaveAttribute("aria-disabled", "true");

      // leaving Bank dropped the change, so coming back shows what is saved
      await screen.getByText("Bank", { exact: true }).click();
      await expect.element(saved_bank(screen)).toBeVisible();
    }, 30_000);

    it("does not offer to go on without a bank while one is saved", async () => {
      account_status_live.mockResolvedValue("ready");
      const id = await seed_step_4();
      await save_bank(id, { o_stripe_account_id: "acct_123" });
      const screen = await render_step_4(id);

      await saved_bank(screen).getByRole("button", { name: "Change" }).click();
      await expect.element(submit_bank(screen)).toBeVisible();
      expect(screen.getByText(/without a bank account/i).query()).toBeNull();
    }, 30_000);

    it("keeps the form open when the change fails, and closes it once a retry lands", async () => {
      const id = await seed_step_4();
      await save_bank(id);
      bank_statement.url = "not-a-url";
      const screen = await render_step_4(id);

      await saved_bank(screen).getByRole("button", { name: "Change" }).click();
      await submit_bank(screen).click();
      const failure = screen.getByText(/invalid url/i);
      await expect.element(failure).toBeInTheDocument();
      // the prompt is modal, so the page behind it has no roles until it closes
      await screen.getByRole("button", { name: "Ok", exact: true }).click();
      await expect.element(failure).not.toBeInTheDocument();
      await expect.element(submit_bank(screen)).toBeVisible();
      expect(saved_bank(screen).query()).toBeNull();

      const [row] = await test_db
        .current!.db.select()
        .from(registrations)
        .where(eq(registrations.id, id));
      expect(row.o_bank_statement).toBe(
        "r2://private/docs/test-user-id/bank.pdf"
      );

      bank_statement.url = "r2://private/docs/test-user-id/new.pdf";
      await submit_bank(screen).click();
      await expect
        .element(
          saved_bank(screen).getByRole("link", { name: "Bank statement" })
        )
        .toHaveAttribute(
          "href",
          doc_href("r2://private/docs/test-user-id/new.pdf")
        );
    }, 30_000);
  });

  it("surfaces the failure when a first save is rejected", async () => {
    // a bank statement url the action's schema rejects
    bank_statement.url = "not-a-url";
    const id = await seed_step_4();
    const screen = await render_step_4(id);

    await screen.getByText("Bank", { exact: true }).click();
    await submit_bank(screen).click();

    // a 4xx is the user's to act on, so the action's own message is shown
    await expect.element(screen.getByText(/invalid url/i)).toBeInTheDocument();
    const [row] = await test_db
      .current!.db.select()
      .from(registrations)
      .where(eq(registrations.id, id));
    expect(row.o_bank_id).toBeNull();
  }, 30_000);

  it("a bank saved from a page opened before staff set it to manual wire is dropped, and the step asks for a statement", async () => {
    const id = await seed_step_4();
    const screen = await render_step_4(id);
    await screen.getByText("Bank", { exact: true }).click();
    await expect.element(submit_bank(screen)).toBeVisible();

    await set_method(id, "manual_wire");
    await submit_bank(screen).click();

    await expect.element(wire_heading(screen)).toBeVisible();
    await set_method(id, "wise");
    await cleanup();
    const again = await render_step_4(id);
    await expect.element(radio(again, "Bank")).not.toBeChecked();
  }, 30_000);

  describe("a registration stripe can never route to", () => {
    // outside the transfer countries
    const abroad = async () => {
      const id = await seed_step_4();
      await test_db
        .current!.db.update(registrations)
        .set({ o_hq_country: "Brazil" })
        .where(eq(registrations.id, id));
      return id;
    };

    // the country is one stripe could route to (the seed's United States):
    // sponsorship alone rules it out. its documents must be seeded
    // for the loader to let the applicant reach step 4.
    const sponsored = async () => {
      const id = await seed_step_4();
      await test_db
        .current!.db.update(registrations)
        .set({
          o_type: "other",
          r_proof_of_identity: "https://example.com/id.pdf",
          o_proof_of_reg: "https://example.com/reg.pdf",
          o_registration_number: "REG-1",
        })
        .where(eq(registrations.id, id));
      return id;
    };

    it.each([
      ["person", "Maria Lopez", "the name of Maria Lopez"],
      ["grantee", null, "the project's own legal name"],
    ] as const)(
      "names the required account holder and no schedule for a U.S. project (%s)",
      async (holder_type, holder, expected) => {
        const id = await seed_step_4();
        await test_db
          .current!.db.update(registrations)
          .set({
            o_type: "us-model-c",
            o_ein: null,
            o_responsible_individuals: [
              {
                name: "Maria Lopez",
                role: "Treasurer",
                email: "maria@example.com",
                id_doc: "r2://private/docs/test-user-id/id.pdf",
              },
            ],
            o_budget_amount: 48000,
            o_payout_holder_type: holder_type,
            o_payout_holder_name: holder,
          })
          .where(eq(registrations.id, id));
        const screen = await render_step_4(id);

        await expect
          .element(screen.getByText(/The bank account must be in/))
          .toHaveTextContent(`The bank account must be in ${expected}.`);

        // staff send these payouts by hand, so the saved card names no schedule
        await submit_bank(screen).click();
        await expect
          .element(saved_bank(screen).getByText(/our team reviews and sends/i))
          .toBeVisible();
        expect(
          saved_bank(screen)
            .getByText(/every 3 days/)
            .query()
        ).toBeNull();
      },
      30_000
    );

    it("requires the bank, says why, and continues once it is saved", async () => {
      const id = await sponsored();
      const screen = await render_step_4(id);

      const required = screen.getByRole("region", {
        name: "Set up your bank payout",
      });
      await expect
        .element(required.getByText("Required", { exact: true }))
        .toBeVisible();
      await expect
        .element(
          required.getByText("Stripe isn't available with fiscal sponsorship.")
        )
        .toBeVisible();
      expect(radio(screen, "Stripe").query()).toBeNull();
      expect(stripe_card(screen).query()).toBeNull();
      expect(continue_link(screen).query()).toBeNull();
      expect_no_wise(screen);

      await submit_bank(screen).click();
      await expect.element(saved_bank(screen)).toBeVisible();
      await continue_link(screen).click();
      await expect.element(screen.getByText(/summary/i)).toBeVisible();
    }, 30_000);

    it("names the country, and never asks stripe about a linked account", async () => {
      const id = await abroad();
      await save_bank(id, { o_stripe_account_id: "acct_123" });
      const screen = await render_step_4(id, "?stripe_connect=connected");

      await expect
        .element(
          screen.getByText(
            /Stripe isn't available for nonprofits headquartered in Brazil/
          )
        )
        .toBeVisible();
      await expect.element(saved_bank(screen)).toBeVisible();
      expect(stripe_card(screen).query()).toBeNull();
      expect(
        screen.getByText("Your Stripe account is connected.").query()
      ).toBeNull();
      expect(account_status_live).not.toHaveBeenCalled();
    }, 30_000);
  });
});

describe("registration step 4: set to manual wire", () => {
  // each upload is stored under a url of its own, and the step keeps what was
  // typed by it
  let STATEMENT = "";
  let OTHER = "";
  let uploads = 0;
  beforeEach(() => {
    uploads++;
    STATEMENT = `r2://private/docs/test-user-id/statement-${uploads}.pdf`;
    OTHER = `r2://private/docs/test-user-id/other-${uploads}.pdf`;
  });

  const READ: IWireRead = {
    account_holder: "Test Org",
    bank_country: "Bangladesh",
    currency: "BDT",
    bank_name: "BRAC Bank",
    bank_code: "BRAKBDDH",
    account_number: "1501202033445566",
    holder_address: "12 Lake Road, Dhaka",
  };
  const matched = { read: READ, name_sent: "Test Org", name_matches: true };
  const unread = { read: null, name_sent: null, name_matches: null };

  async function seed_wired() {
    const id = await seed_step_4();
    await set_method(id, "manual_wire");
    return id;
  }

  /** a statement on file, read or still to be */
  async function seed_statement(
    id: string,
    o: Partial<typeof registration_wire_details.$inferInsert> = {}
  ) {
    await test_db.current!.db.insert(registration_wire_details).values({
      registration_id: id,
      statement_url: STATEMENT,
      ...matched,
      read_at: "2026-12-30T00:00:00.000Z",
      ...o,
    });
  }

  const reg_row = async (id: string) => {
    const [row] = await test_db
      .current!.db.select()
      .from(registrations)
      .where(eq(registrations.id, id));
    return row;
  };
  const wire_rows = () =>
    test_db.current!.db.select().from(registration_wire_details);

  const picker = (screen: TScreen) =>
    screen.container.querySelector<HTMLInputElement>("input[type=file]")!;
  const pick = (
    screen: TScreen,
    name: string,
    url: string | Promise<string> = STATEMENT
  ) => {
    upload_file.mockResolvedValueOnce(url);
    return userEvent.upload(
      picker(screen),
      new File(["pdf"], name, { type: "application/pdf" })
    );
  };
  /** an answer that waits until the test gives it */
  const later = <T,>() => {
    let give!: (x: T) => void;
    const answer = new Promise<T>((resolve) => {
      give = resolve;
    });
    return { answer, give };
  };
  const loaded = (screen: TScreen) => screen.getByTestId("loaded-statement");
  const field = (screen: TScreen, name: string) =>
    // the label's required mark is part of the name
    screen.getByRole("textbox", { name: new RegExp(`^${name}( \\*)?$`) });
  const confirm = (screen: TScreen) =>
    screen.getByRole("button", { name: "Confirm details" });

  it("asks for a statement alone, reads it into the form, and goes on once the applicant confirms", async () => {
    const id = await seed_wired();
    // what the reading waits on
    let finish!: (x: unknown) => void;
    read_statement.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    const screen = await render_step_4(id);

    await expect.element(wire_heading(screen)).toBeVisible();
    expect(radio(screen, "Bank").query()).toBeNull();
    expect(field(screen, "Account number").query()).toBeNull();
    expect_no_wise(screen);

    await pick(screen, "june.pdf");
    await expect
      .element(screen.getByText("Reading your statement with AI…"))
      .toBeVisible();
    expect(confirm(screen).query()).toBeNull();
    finish({ ...matched, read: { ...READ, holder_address: null } });

    await expect
      .element(field(screen, "Account number"))
      .toHaveValue(READ.account_number);
    expect(read_statement).toHaveBeenCalledWith(STATEMENT, "Test Org");
    await expect
      .element(screen.getByRole("link", { name: /june\.pdf/ }))
      .toHaveAttribute("href", doc_href(STATEMENT, location.origin));
    await expect
      .element(field(screen, "SWIFT code"))
      .toHaveValue(READ.bank_code);
    expect(screen.getByText(/doesn't match/).query()).toBeNull();
    expect(screen.getByText("Required", { exact: true }).query()).toBeNull();
    expect_no_wise(screen);

    // the one value the statement didn't print
    await confirm(screen).click();
    await expect
      .element(screen.getByText("Required", { exact: true }))
      .toBeVisible();
    await expect.element(field(screen, "Account holder address")).toHaveFocus();
    await field(screen, "Account holder address").fill("14 Lake Road, Dhaka");
    await confirm(screen).click();
    await expect.element(screen.getByText("summary")).toBeVisible();

    await cleanup();
    const again = await render_step_4(id);
    await expect
      .element(field(again, "Account holder address"))
      .toHaveValue("14 Lake Road, Dhaka");
    expect(read_statement).toHaveBeenCalledOnce();
  });

  it("a holder ai says isn't the nonprofit is pointed out and stops nothing", async () => {
    const id = await seed_wired();
    await seed_statement(id, {
      read: { ...READ, account_holder: "Rahim Uddin" },
      name_matches: false,
    });
    const screen = await render_step_4(id);
    const mismatch = screen
      .getByText("This doesn't match your nonprofit's name, Test Org.")
      .first();

    await expect.element(mismatch).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Upload another statement" }))
      .toBeVisible();

    await field(screen, "Account holder").fill("Test Org");
    await expect.element(mismatch).not.toBeInTheDocument();
    await field(screen, "Account holder").fill("Rahim Uddin");
    await expect.element(mismatch).toBeVisible();

    await confirm(screen).click();
    await expect.element(screen.getByText("summary")).toBeVisible();
  });

  it("a statement that can't be read leaves the form to fill in, and another one can take its place", async () => {
    const id = await seed_wired();
    await seed_statement(id, unread);
    read_statement.mockResolvedValueOnce(matched);
    const screen = await render_step_4(id);

    await expect
      .element(screen.getByText("We couldn't read this statement."))
      .toBeVisible();
    await expect.element(field(screen, "Account number")).toHaveValue("");

    await pick(screen, "other.pdf", OTHER);
    await expect
      .element(field(screen, "Account number"))
      .toHaveValue(READ.account_number);
    expect(
      screen.getByText("We couldn't read this statement.").query()
    ).toBeNull();
    await expect
      .element(screen.getByRole("link", { name: /other\.pdf/ }))
      .toBeVisible();
  });

  it("confirming with several fields empty puts focus on the first of them", async () => {
    const id = await seed_wired();
    await seed_statement(id, unread);
    const screen = await render_step_4(id);

    await confirm(screen).click();

    await expect
      .element(screen.getByText("Required", { exact: true }).first())
      .toBeVisible();
    await expect.element(field(screen, "Account holder")).toHaveFocus();
  });

  it("an unread statement's form, filled in with a country and currency from their lists, is confirmed", async () => {
    const id = await seed_wired();
    await seed_statement(id, unread);
    const screen = await render_step_4(id);

    await field(screen, "Account holder").fill("Test Org");
    await screen.getByRole("combobox", { name: /bank country/i }).click();
    await screen
      .getByRole("option", { name: "United States", exact: true })
      .click();
    await screen.getByRole("combobox", { name: /currency/i }).click();
    await screen.getByRole("option", { name: /^USD / }).click();
    await field(screen, "Bank").fill("Chase Bank");
    await field(screen, "Routing number").fill("021000021");
    await field(screen, "Account number").fill("000123456789");
    await field(screen, "Account holder address").fill("1 Main St, Austin");
    await confirm(screen).click();

    await expect.element(screen.getByText("summary")).toBeVisible();
    const [row] = await wire_rows();
    expect(row.confirmed).toEqual({
      account_holder: "Test Org",
      bank_country: "United States",
      currency: "USD",
      bank_name: "Chase Bank",
      bank_code: "021000021",
      account_number: "000123456789",
      holder_address: "1 Main St, Austin",
    });

    await cleanup();
    const reopened = await render_step_4(id);
    await expect
      .element(field(reopened, "Account holder"))
      .toHaveValue("Test Org");
    expect(
      reopened.getByText("We couldn't read this statement.").query()
    ).toBeNull();
  });

  it("a fiscally sponsored project sees its own upload hint and mismatch wording", async () => {
    const id = await seed_wired();
    await test_db
      .current!.db.update(registrations)
      .set({
        o_type: "us-model-c",
        o_ein: null,
        o_responsible_individuals: [
          {
            name: "Maria Santos",
            role: "Treasurer",
            email: "maria@example.com",
            id_doc: "r2://private/docs/test-user-id/id.pdf",
          },
        ],
        o_budget_amount: 48000,
        o_payout_holder_type: "person",
        o_payout_holder_name: "Maria Santos",
      })
      .where(eq(registrations.id, id));
    const upload_screen = await render_step_4(id);
    await expect
      .element(
        upload_screen.getByText(
          "Should be in the name Maria Santos and show the account number and bank details."
        )
      )
      .toBeVisible();

    await seed_statement(id, {
      ...matched,
      name_sent: "Maria Santos",
      name_matches: false,
    });
    await cleanup();
    const form_screen = await render_step_4(id);
    await expect
      .element(
        form_screen.getByText(
          "Warning: This doesn't match the name the account must be in, Maria Santos."
        )
      )
      .toBeVisible();
  });

  it("a confirmed statement that is replaced is no longer confirmed", async () => {
    const id = await seed_wired();
    await seed_statement(id, { confirmed: READ as IWireDetails });
    await test_db
      .current!.db.update(registrations)
      .set({ wire_confirmed_at: "2026-12-30T00:00:00.000Z" })
      .where(eq(registrations.id, id));
    read_statement.mockResolvedValueOnce({
      ...matched,
      read: { ...READ, account_number: "777" },
    });
    const screen = await render_step_4(id);
    await expect
      .element(field(screen, "Account number"))
      .toHaveValue(READ.account_number);

    await pick(screen, "other.pdf", OTHER);
    await expect.element(field(screen, "Account number")).toHaveValue("777");

    expect((await reg_row(id)).wire_confirmed_at).toBeNull();
  });

  it("keeps the statement it had when a replacement isn't a pdf", async () => {
    const id = await seed_wired();
    await seed_statement(id);
    const screen = await render_step_4(id);
    await expect.element(field(screen, "Account number")).toBeVisible();

    await userEvent.upload(
      picker(screen),
      new File(["x"], "photo.png", { type: "image/png" })
    );

    await expect
      .element(screen.getByText("photo.png is not a PDF file."))
      .toBeVisible();
    await expect
      .element(field(screen, "Account number"))
      .toHaveValue(READ.account_number);
    expect(upload_file).not.toHaveBeenCalled();
  });

  it("puts back what was read, and only while something was changed", async () => {
    const id = await seed_wired();
    await seed_statement(id);
    const screen = await render_step_4(id);
    const reset = screen.getByRole("button", { name: "Reset changes" });

    await expect.element(field(screen, "Bank")).toHaveValue(READ.bank_name);
    expect(reset.query()).toBeNull();
    await field(screen, "Bank").fill("City Bank");
    await reset.click();
    await expect.element(field(screen, "Bank")).toHaveValue(READ.bank_name);
    await expect.element(reset).not.toBeInTheDocument();
  });

  it("putting back the bank country takes back what the other country said of the code", async () => {
    const id = await seed_wired();
    await seed_statement(id);
    const screen = await render_step_4(id);
    await field(screen, "Bank").clear();
    await confirm(screen).click();
    await expect
      .element(screen.getByText("Required", { exact: true }))
      .toBeVisible();

    await screen.getByRole("combobox", { name: /bank country/i }).click();
    await screen
      .getByRole("option", { name: "United States", exact: true })
      .click();
    await expect.element(screen.getByText("Enter the 9 digits")).toBeVisible();
    await screen.getByRole("button", { name: "Reset changes" }).click();

    await expect
      .element(field(screen, "SWIFT code"))
      .toHaveValue(READ.bank_code);
    await expect
      .element(field(screen, "SWIFT code"))
      .toHaveAttribute("aria-invalid", "false");
  });

  it("keeps what was typed for an applicant who leaves the step and comes back", async () => {
    const id = await seed_wired();
    await seed_statement(id);
    const screen = await render_step_4(id);
    await field(screen, "Bank").fill("City Bank");
    await cleanup();

    const again = await render_step_4(id);
    await expect.element(field(again, "Bank")).toHaveValue("City Bank");
  });

  it("reads a statement whose reading was cut short", async () => {
    const id = await seed_wired();
    await seed_statement(id, { ...unread, read_at: null });
    read_statement.mockResolvedValueOnce(matched);
    const screen = await render_step_4(id);

    await expect
      .element(field(screen, "Account number"))
      .toHaveValue(READ.account_number);
    expect(read_statement).toHaveBeenCalledOnce();
  });

  it("a statement removed while it is read stays removed once the reading ends", async () => {
    const id = await seed_wired();
    let finish!: (x: unknown) => void;
    read_statement.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    const screen = await render_step_4(id);
    await pick(screen, "june.pdf");
    await vi.waitFor(() => expect(read_statement).toHaveBeenCalledOnce());

    await screen.getByRole("button", { name: /remove/i }).click();
    await expect
      .element(screen.getByText(/^Reading your/))
      .not.toBeInTheDocument();
    // the removal is done before the reading ends
    await vi.waitFor(() => expect(posts).toHaveLength(2));
    await posts[1];
    finish(matched);
    await posts[0];
    expect(await wire_rows()).toEqual([]);

    await cleanup();
    const again = await render_step_4(id);
    await expect.element(wire_heading(again)).toBeVisible();
    expect(confirm(again).query()).toBeNull();
  });

  it("Remove pressed after staff switched it back leaves the statement, and shows the choice again", async () => {
    const id = await seed_wired();
    read_statement.mockReturnValueOnce(later<typeof matched>().answer);
    const screen = await render_step_4(id);
    await pick(screen, "june.pdf");
    await vi.waitFor(() => expect(read_statement).toHaveBeenCalledOnce());

    await set_method(id, "wise");
    await screen.getByRole("button", { name: /remove/i }).click();

    await expect.element(radio(screen, "Bank")).toBeInTheDocument();
    expect(await wire_rows()).toMatchObject([{ statement_url: STATEMENT }]);
  });

  it("a statement replaced while it is read never opens its form", async () => {
    const id = await seed_wired();
    const first = later<typeof matched>();
    const second = later<typeof matched>();
    const upload = later<string>();
    read_statement
      .mockReturnValueOnce(first.answer)
      .mockReturnValueOnce(second.answer);
    const screen = await render_step_4(id);
    await pick(screen, "june.pdf");
    await expect.element(screen.getByText(/^Reading your/)).toBeVisible();

    await pick(screen, "other.pdf", upload.answer);
    await expect
      .element(screen.getByRole("button", { name: "Cancel" }))
      .toBeVisible();
    first.give(matched);
    await expect.element(loaded(screen)).toHaveAttribute("data-url", STATEMENT);
    upload.give(OTHER);

    await expect.element(screen.getByText(/^Reading your/)).toBeVisible();
    expect(confirm(screen).query()).toBeNull();
    second.give({ ...matched, read: { ...READ, account_number: "777" } });
    await expect.element(field(screen, "Account number")).toHaveValue("777");
  });

  it("cancelling a replacement shows the statement another tab put there meanwhile", async () => {
    const id = await seed_wired();
    const first = later<typeof matched>();
    read_statement.mockReturnValueOnce(first.answer);
    const screen = await render_step_4(id);
    await pick(screen, "june.pdf");
    await expect.element(screen.getByText(/^Reading your/)).toBeVisible();
    await pick(screen, "july.pdf", later<string>().answer);
    const cancel = screen.getByRole("button", { name: "Cancel" });
    await expect.element(cancel).toBeVisible();

    await test_db.current!.db.update(registration_wire_details).set({
      statement_url: OTHER,
      read: { ...READ, account_number: "777" },
      name_sent: "Test Org",
      name_matches: true,
      read_at: "2026-12-30T00:00:00.000Z",
    });
    first.give(matched);
    await expect.element(loaded(screen)).toHaveAttribute("data-url", OTHER);
    await cancel.click();

    await expect.element(field(screen, "Account number")).toHaveValue("777");
    // confirming goes through only while the row still holds it
    await confirm(screen).click();
    await expect.element(screen.getByText("summary")).toBeVisible();
    expect(read_statement).toHaveBeenCalledOnce();
  });

  it("confirming after staff switched it back saves nothing, and shows the choice again", async () => {
    const id = await seed_wired();
    await seed_statement(id);
    const screen = await render_step_4(id);
    await expect.element(confirm(screen)).toBeVisible();

    await set_method(id, "wise");
    await confirm(screen).click();

    await expect.element(radio(screen, "Bank")).not.toBeChecked();
    await expect
      .element(continue_link(screen))
      .toHaveAttribute("aria-disabled", "true");
  });

  it("confirming a statement another tab replaced shows the new one instead, and confirms nothing", async () => {
    const id = await seed_wired();
    await seed_statement(id);
    const screen = await render_step_4(id);
    await expect.element(confirm(screen)).toBeVisible();

    await test_db.current!.db.update(registration_wire_details).set({
      statement_url: OTHER,
      read: { ...READ, account_number: "777" },
    });
    await confirm(screen).click();

    await expect.element(field(screen, "Account number")).toHaveValue("777");
    expect(screen.getByText("summary").query()).toBeNull();
    expect((await reg_row(id)).wire_confirmed_at).toBeNull();
  });

  it("confirming an application submitted meanwhile leaves it submitted and unconfirmed", async () => {
    const id = await seed_wired();
    await seed_statement(id);
    const screen = await render_step_4(id);
    await expect.element(confirm(screen)).toBeVisible();

    await test_db
      .current!.db.update(registrations)
      .set({ status: "02" })
      .where(eq(registrations.id, id));
    await confirm(screen).click();

    await expect.element(screen.getByText("summary")).toBeVisible();
    expect(await reg_row(id)).toMatchObject({
      status: "02",
      wire_confirmed_at: null,
    });
  });

  it("refuses a post from someone who isn't the applicant, and saves nothing", async () => {
    const id = await seed_wired();
    await seed_statement(id);
    const screen = await render_step_4(id);
    await expect.element(confirm(screen)).toBeVisible();

    mock_get_session.mockResolvedValue({
      user: { id: "other-user-id", email: "other@example.com", role: null },
    } as any);
    await confirm(screen).click();

    await expect.element(screen.getByText("refused 403")).toBeVisible();
    expect(await wire_rows()).toMatchObject([{ confirmed: null }]);
    expect((await reg_row(id)).wire_confirmed_at).toBeNull();
  });

  it("says a failed confirm wasn't saved, and keeps what was typed for when the applicant comes back", async () => {
    const id = await seed_wired();
    await seed_statement(id);
    const screen = await render_step_4(id);
    await field(screen, "Bank").fill("City Bank");
    const write = vi
      .spyOn(test_db.current!.db, "transaction")
      .mockRejectedValueOnce(new Error("db down"));

    await confirm(screen).click();

    await expect
      .element(screen.getByText("Your details weren't saved. Try again later."))
      .toBeVisible();
    await expect.element(field(screen, "Bank")).toHaveValue("City Bank");
    write.mockRestore();
    await cleanup();
    const again = await render_step_4(id);
    await expect.element(field(again, "Bank")).toHaveValue("City Bank");
  });

  it("refuses a document that isn't the applicant's own", async () => {
    const id = await seed_wired();
    const screen = await render_step_4(id);
    await expect.element(wire_heading(screen)).toBeVisible();

    await pick(
      screen,
      "june.pdf",
      "r2://private/docs/someone-else/statement.pdf"
    );

    await expect
      .element(screen.getByRole("button", { name: "Ok", exact: true }))
      .toBeVisible();
    expect(read_statement).not.toHaveBeenCalled();
  });
});
