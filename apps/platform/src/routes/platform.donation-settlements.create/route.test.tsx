import { HttpResponse, http } from "msw";
import { createRoutesStub, Link, Outlet } from "react-router";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";
import { mswWorker } from "#/setup-tests-browser";
import { local_today_iso } from "./bank-amounts";
import type { ISettlementPreview } from "./types";

// the real action and loader are exercised in api.test.ts; here they stand in
// so the page's own wiring is what's under test, without the server graph
vi.mock("./api", () => ({ action: vi.fn(), loader: vi.fn() }));

import Page, { ErrorBoundary, shouldRevalidate } from "./route";

const legacy_preview = {
  npo_name: "Test NPO",
  fiscal_sponsored: false,
  nav_price: 1,
  txs: [],
} as ISettlementPreview;

const wire_preview = {
  npo_name: "Freegan Food Foundation",
  fiscal_sponsored: true,
  nav_price: 1,
  txs: [
    {
      _record: "distribution",
      gross: 1000,
      net: 951.75,
      currency: "USD",
      fees: { processing: 4.25, base: 15, fsa: 29 },
      fee_allowance: 0,
      fee_allowance_excess: 0,
    },
    {
      _record: "revenue_log",
      status: "final",
      type: "base-fee",
      gross: 15,
      commission: 0,
      revenue: 15,
    },
    {
      _record: "revenue_log",
      status: "final",
      type: "fsa-fee",
      gross: 29,
      commission: 0,
      revenue: 29,
    },
    {
      _record: "balance_tx",
      status: "final",
      account: "liq",
      account_other: "donation",
      bal_begin: 0,
      bal_end: 951.75,
      amount: 951.75,
    },
  ],
} as ISettlementPreview;

const ach_pending_preview = {
  npo_name: "Sunrise Clinic",
  fiscal_sponsored: false,
  nav_price: 1,
  txs: [
    {
      _record: "distribution",
      gross: 123.45,
      net: 123.45,
      currency: "USD",
      fees: { processing: 0, base: 0, fsa: 0 },
      fee_allowance: 0,
      fee_allowance_excess: 0,
    },
    {
      _record: "payout",
      type: "pending",
      amount: 123.45,
      recipient: 42,
    },
  ],
} as ISettlementPreview;

function setup(opts?: {
  fail_first_500?: boolean;
  duplicate_first_ref?: boolean;
  preview_error?: string;
  /** refuses the first preview with this and lets the next through. both wait:
   * an instant load can end before the page renders with the last answer */
  preview_error_once?: string;
  preview_data?: ISettlementPreview;
  preview_donor?: { name: string; email: string };
  receipt_unsent_id?: string;
  /** a pledge was made on some nonprofit's own site */
  has_pledges?: boolean;
  /** what the confirm answers instead of recording */
  refusal?: string;
}) {
  const keys: string[] = [];
  const posted: Record<string, string>[] = [];
  const preview_params: Record<string, string>[] = [];
  let fail_500 = opts?.fail_first_500 ?? true;
  let dup_ref = opts?.duplicate_first_ref ?? false;
  let error_once = opts?.preview_error_once;
  const active_preview = opts?.preview_data ?? legacy_preview;

  const Stub = createRoutesStub([
    {
      path: "/settlements",
      Component: () => (
        <>
          <Link to="create">New settlement</Link>
          <Outlet />
        </>
      ),
      children: [
        {
          path: "create",
          Component: Page as any,
          ErrorBoundary,
          shouldRevalidate,
          loader: async ({ request }) => {
            const sp = new URL(request.url).searchParams;
            const net = Number(sp.get("net"));
            if (net > 0) {
              preview_params.push(Object.fromEntries(sp));
              // a pledge that is settled has nothing left to preview
              if (sp.has("pledge_id") && posted.length > 0) {
                return { preview: null, previews: [], error: "Recorded." };
              }
              if (opts?.preview_error_once) {
                await new Promise((r) => setTimeout(r, 200));
              }
              if (error_once) {
                const error = error_once;
                error_once = undefined;
                return { preview: null, previews: [], error };
              }
              if (opts?.preview_error) {
                return {
                  preview: null,
                  previews: [],
                  error: opts.preview_error,
                };
              }
              return {
                preview: active_preview,
                previews: [active_preview],
                error: null,
                donor: opts?.preview_donor,
              };
            }
            return {
              preview: null,
              previews: [],
              error: null,
              has_pledges: opts?.has_pledges ?? false,
            };
          },
          action: async ({ request }) => {
            const fd = await request.formData();
            const obj = Object.fromEntries(
              [...fd.entries()].map(([k, val]) => [k, String(val)])
            );
            keys.push(obj.idempotency_key ?? "");
            posted.push(obj);
            if (fail_500) {
              fail_500 = false;
              throw new Response("boom", { status: 500 });
            }
            if (opts?.refusal) {
              return { ok: false as const, error: opts.refusal };
            }
            if (dup_ref) {
              dup_ref = false;
              return {
                ok: false as const,
                error:
                  "A donation with this bank transfer reference is already recorded.",
              };
            }
            if (opts?.receipt_unsent_id) {
              return {
                ok: true as const,
                receipt_unsent_id: opts.receipt_unsent_id,
              };
            }
            return { ok: true as const };
          },
        },
      ],
    },
  ]);
  return { Stub, keys, posted, preview_params };
}

type Screen = Awaited<ReturnType<typeof render>>;

// inside the dialog the backdrop intercepts playwright's pointer, so presses
// go through the dom
const press = (screen: Screen, name: string) =>
  (
    screen.getByRole("button", { name, exact: true }).element() as HTMLElement
  ).click();

// the control shows the label; the action still receives the machine value
async function choose_method(screen: Screen, label: string) {
  await screen.getByRole("combobox", { name: /^Method/ }).click();
  await screen.getByRole("option", { name: label, exact: true }).click();
}

async function pick_npo(screen: Screen, query: string, option_name: string) {
  const box = screen.getByRole("combobox", { name: /^Nonprofit/ });
  await box.click();
  await box.fill(query);
  await expect
    .element(screen.getByRole("option", { name: option_name }))
    .toBeVisible();
  await screen.getByRole("option", { name: option_name }).click();
}

async function fill_bank_date(
  screen: Screen,
  month: string,
  day: string,
  year: string,
  /** the number inputs ahead of the date */
  before = 0
) {
  const segments = screen.getByRole("spinbutton");
  await segments.nth(before + 2).click();
  await userEvent.keyboard(year);
  await segments.nth(before).click();
  await userEvent.keyboard(month);
  await segments.nth(before + 1).click();
  await userEvent.keyboard(day);
  await userEvent.tab();
}

async function preview_and_confirm(screen: Screen, net: string) {
  await expect
    .element(screen.getByRole("heading", { name: "New settlement" }))
    .toBeVisible();
  await choose_method(screen, "Employer match");
  await screen.getByLabelText("For donation ID").fill("gift-1");
  await screen.getByLabelText("Net amount (USD)").fill(net);
  await screen.getByLabelText("Reference / Grant ID").fill("ACME #42");
  press(screen, "Preview");
  await expect
    .element(screen.getByRole("heading", { name: "Confirm settlement" }))
    .toBeVisible();
  press(screen, "Confirm");
}

async function fail_and_reopen(screen: Screen) {
  await expect
    .element(screen.getByText("Something went wrong", { exact: true }).first())
    .toBeVisible();
  press(screen, "Ok");
  await expect
    .element(screen.getByText("Something went wrong", { exact: true }))
    .not.toBeInTheDocument();
  (
    screen
      .getByRole("link", { name: "New settlement" })
      .element() as HTMLElement
  ).click();
}

function split_iso(iso: string): [string, string, string] {
  const [y, m, d] = iso.split("-");
  return [m!, d!, y!];
}

function add_days_iso(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  return local_today_iso(new Date(y!, m! - 1, d! + days));
}

beforeEach(() => {
  sessionStorage.clear();
  mswWorker.use(
    http.get("/api/npos", () =>
      HttpResponse.json({
        items: [{ id: 42, name: "Freegan Food Foundation" }],
      })
    )
  );
});

describe("settlement create — a confirm that never answered", () => {
  test("previewing the same settlement again confirms under the same key", async () => {
    const { Stub, keys } = setup();
    const screen = await render(
      <Stub initialEntries={["/settlements/create"]} />
    );

    await preview_and_confirm(screen, "100");
    await fail_and_reopen(screen);
    await preview_and_confirm(screen, "100");

    await expect
      .element(screen.getByRole("heading", { name: "Settlement created" }))
      .toBeVisible();
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });

  test("a changed value is a different settlement, under a new key", async () => {
    const { Stub, keys } = setup();
    const screen = await render(
      <Stub initialEntries={["/settlements/create"]} />
    );

    await preview_and_confirm(screen, "100");
    await fail_and_reopen(screen);
    await preview_and_confirm(screen, "250");

    await expect
      .element(screen.getByRole("heading", { name: "Settlement created" }))
      .toBeVisible();
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
  });
});

describe("settlement create — source-specific fields", () => {
  test("the donation id is asked for a match, not for stock", async () => {
    const { Stub } = setup();
    const screen = await render(
      <Stub initialEntries={["/settlements/create"]} />
    );
    await expect
      .element(screen.getByRole("heading", { name: "New settlement" }))
      .toBeVisible();

    await choose_method(screen, "Employer match");
    await expect
      .element(screen.getByLabelText("For donation ID"))
      .toBeVisible();

    await choose_method(screen, "Stocks");
    await expect
      .element(screen.getByLabelText("For donation ID"))
      .not.toBeInTheDocument();
  });

  test("a stock gift asks for its shares and the day they came, shows them to confirm, and sends them", async () => {
    const { Stub, posted } = setup({ fail_first_500: false });
    const screen = await render(
      <Stub initialEntries={["/settlements/create"]} />
    );
    await expect
      .element(screen.getByRole("heading", { name: "New settlement" }))
      .toBeVisible();
    expect(screen.getByLabelText("Shares received").query()).toBeNull();

    await choose_method(screen, "Stocks");
    await pick_npo(screen, "Freegan", "Freegan Food Foundation");
    await screen.getByLabelText("Net amount (USD)").fill("1234.50");
    await screen.getByLabelText("Reference / Grant ID").fill("Schwab #7");
    press(screen, "Preview");
    for (const missing of [
      "Enter the company name.",
      "Enter the ticker.",
      "Enter the number of shares.",
      "Enter the date the gift was received.",
    ]) {
      await expect.element(screen.getByText(missing)).toBeVisible();
    }

    await screen.getByLabelText("Company").fill(" ACME Corp ");
    await screen.getByLabelText("Ticker").fill("acme");
    await screen.getByLabelText("Shares received").fill("10.5");
    await fill_bank_date(screen, "11", "30", "2026", 1);
    press(screen, "Preview");

    await expect
      .element(screen.getByText("10.5 shares of ACME Corp (ACME)"))
      .toBeVisible();
    await expect.element(screen.getByText("Nov 30, 2026")).toBeVisible();
    // no pledge, so no receipt goes out by itself, and the donor can ask for
    // one only under their own email
    await expect
      .element(screen.getByText(/^Not emailed\. Add the donor's email/))
      .toBeVisible();
    press(screen, "Back");
    await screen.getByLabelText("Donor email").fill("ada@example.org");
    press(screen, "Preview");
    await expect
      .element(screen.getByText(/^Not emailed\. A donor with an account/))
      .toBeVisible();
    press(screen, "Confirm");
    await expect
      .element(screen.getByRole("heading", { name: "Settlement created" }))
      .toBeVisible();
    expect(posted).toMatchObject([
      {
        from: "stocks",
        donor_email: "ada@example.org",
        stock_name: "ACME Corp",
        stock_ticker: "ACME",
        stock_shares: "10.5",
        received_on: "2026-11-30",
      },
    ]);
  });

  test("before any pledge was made, a cheque or a stock gift is asked for none", async () => {
    const { Stub } = setup();
    const screen = await render(
      <Stub initialEntries={["/settlements/create"]} />
    );

    for (const method of ["Cheque", "Stocks"]) {
      await choose_method(screen, method);
      await expect
        .element(screen.getByRole("combobox", { name: /^Method/ }))
        .toHaveTextContent(method);
      expect(screen.getByText(/pledge/i).query()).toBeNull();
    }
  });

  test("a pledge needs no nonprofit, asks for the day it was received, and confirms against its own donor", async () => {
    const { Stub, posted, preview_params } = setup({
      fail_first_500: false,
      has_pledges: true,
      preview_donor: { name: "Ada Lovelace", email: "ada@example.org" },
    });
    const screen = await render(
      <Stub initialEntries={["/settlements/create"]} />
    );
    await expect
      .element(screen.getByRole("heading", { name: "New settlement" }))
      .toBeVisible();
    // an IRA gift comes as a cheque, the method the form opens on
    await expect
      .element(screen.getByLabelText("Pledge donation ID"))
      .toBeVisible();
    expect(screen.getByText("Date received").query()).toBeNull();
    const nonprofit = screen.getByRole("combobox", { name: /^Nonprofit/ });
    press(screen, "Preview");
    await expect
      .element(nonprofit)
      .toHaveAccessibleDescription("Select a nonprofit");
    await screen.getByLabelText("Pledge donation ID").fill("pledge-1");
    await expect.element(nonprofit).not.toHaveAccessibleDescription();
    await screen.getByLabelText("Net amount (USD)").fill("1234.50");
    await screen.getByLabelText("Reference / Grant ID").fill("Check #7");

    press(screen, "Preview");
    await expect
      .element(screen.getByText("Enter the date the gift was received."))
      .toBeVisible();
    await fill_bank_date(screen, "11", "30", "2026", 1);
    press(screen, "Preview");

    await expect
      .element(screen.getByRole("heading", { name: "Confirm settlement" }))
      .toBeVisible();
    await expect.element(screen.getByText("ada@example.org")).toBeVisible();
    await expect.element(screen.getByText("Nov 30, 2026")).toBeVisible();
    expect(preview_params.at(-1)).toMatchObject({
      from: "cheque",
      net: "1234.50",
      pledge_id: "pledge-1",
    });
    press(screen, "Confirm");
    await expect
      .element(screen.getByRole("heading", { name: "Settlement created" }))
      .toBeVisible();
    expect(posted).toMatchObject([
      { from: "cheque", pledge_id: "pledge-1", received_on: "2026-11-30" },
    ]);
    await expect
      .element(screen.getByText("Settlement for $1,234.50 to Test NPO"))
      .toBeVisible();
  });

  test("a stock pledge needs no nonprofit, and goes on with the shares that arrived", async () => {
    const { Stub, posted, preview_params } = setup({
      fail_first_500: false,
      has_pledges: true,
      preview_donor: { name: "Ada Lovelace", email: "ada@example.org" },
    });
    const screen = await render(
      <Stub initialEntries={["/settlements/create"]} />
    );
    await choose_method(screen, "Stocks");
    await screen.getByLabelText("Pledge donation ID").fill("pledge-1");
    await screen.getByLabelText("Net amount (USD)").fill("1234.50");
    await screen.getByLabelText("Reference / Grant ID").fill("Schwab #7");
    await screen.getByLabelText("Company").fill("ACME Corp");
    await screen.getByLabelText("Ticker").fill("ACME");
    await screen.getByLabelText("Shares received").fill("9.5");
    await fill_bank_date(screen, "11", "30", "2026", 1);
    press(screen, "Preview");

    await expect
      .element(screen.getByText("Emailed to the donor with this date"))
      .toBeVisible();
    expect(preview_params.at(-1)).toMatchObject({
      from: "stocks",
      pledge_id: "pledge-1",
    });
    press(screen, "Confirm");
    await expect
      .element(screen.getByRole("heading", { name: "Settlement created" }))
      .toBeVisible();
    expect(posted).toMatchObject([
      { from: "stocks", pledge_id: "pledge-1", stock_shares: "9.5" },
    ]);
  });

  test("a pledge refused under the wrong method previews in one press once the method is right", async () => {
    const refusal =
      "Donation pledge-1 is a stock pledge, so set the method to Stocks.";
    const { Stub, preview_params } = setup({
      has_pledges: true,
      preview_error_once: refusal,
    });
    const screen = await render(
      <Stub initialEntries={["/settlements/create"]} />
    );
    await screen.getByLabelText("Pledge donation ID").fill("pledge-1");
    await screen.getByLabelText("Net amount (USD)").fill("1234.50");
    await screen.getByLabelText("Reference / Grant ID").fill("Schwab #7");
    await fill_bank_date(screen, "11", "30", "2026", 1);
    press(screen, "Preview");
    await expect.element(screen.getByText(refusal)).toBeVisible();

    await choose_method(screen, "Stocks");
    await screen.getByLabelText("Company").fill("ACME Corp");
    await screen.getByLabelText("Ticker").fill("ACME");
    await screen.getByLabelText("Shares received").fill("9.5");
    press(screen, "Preview");

    await expect
      .element(screen.getByRole("heading", { name: "Confirm settlement" }))
      .toBeVisible();
    expect(preview_params).toMatchObject([
      { from: "cheque" },
      { from: "stocks" },
    ]);
  });

  test("a pledge someone else settled first says so, over what was being confirmed", async () => {
    const refusal = "Donation pledge-1 is already recorded.";
    const { Stub } = setup({
      fail_first_500: false,
      has_pledges: true,
      refusal,
    });
    const screen = await render(
      <Stub initialEntries={["/settlements/create"]} />
    );
    await screen.getByLabelText("Pledge donation ID").fill("pledge-1");
    await screen.getByLabelText("Net amount (USD)").fill("1000");
    await screen.getByLabelText("Reference / Grant ID").fill("Check 12");
    await fill_bank_date(screen, "11", "30", "2026", 1);
    press(screen, "Preview");
    await expect
      .element(screen.getByRole("heading", { name: "Confirm settlement" }))
      .toBeVisible();

    press(screen, "Confirm");

    await expect.element(screen.getByText(refusal)).toBeVisible();
    await expect.element(screen.getByText("Test NPO")).toBeVisible();
  });
});

describe("settlement create — offline ACH and wire 3-step flow", () => {
  test("wire auto-fills gross, derives intermediary deduction, validates step 2, and handles duplicate reference recovery", async () => {
    const { Stub, posted, preview_params } = setup({
      fail_first_500: false,
      duplicate_first_ref: true,
      preview_data: wire_preview,
    });
    const screen = await render(
      <Stub initialEntries={["/settlements/create"]} />
    );

    await choose_method(screen, "Wire transfer");
    await expect
      .element(screen.getByRole("navigation", { name: "Settlement steps" }))
      .toBeVisible();

    await pick_npo(screen, "Freegan", "Freegan Food Foundation");
    const today = local_today_iso();
    const [tm, td, ty] = split_iso(today);
    await fill_bank_date(screen, tm, td, ty);
    await screen
      .getByLabelText(/^Bank transfer reference/)
      .fill("TRANSFER-401");
    await screen.getByLabelText(/^Posted deposit/).fill("995.75");
    await screen.getByLabelText(/^Incoming bank fee/).fill("3.99");

    // Gross gift auto-fills to 999.74; editing higher to 1000.00 derives 0.26 intermediary
    await expect
      .element(screen.getByLabelText(/^Gross gift/))
      .toHaveValue("999.74");
    await screen.getByLabelText(/^Gross gift/).fill("1000.00");
    await expect
      .element(screen.getByLabelText("Intermediary deduction"))
      .toHaveTextContent("$0.26");

    press(screen, "Continue");

    // Step 2: no receipt default selected; submitting without a choice errors
    await expect
      .element(screen.getByRole("group", { name: /^Tax receipt/ }))
      .toBeVisible();
    press(screen, "Preview");
    await expect
      .element(
        screen.getByText("Choose whether to send the donor a tax receipt.")
      )
      .toBeVisible();

    // Choosing send requires donor name & email
    await screen.getByLabelText(/Send tax receipt to named donor/).click();
    press(screen, "Preview");
    await expect
      .element(screen.getByText("Enter the donor's name."))
      .toBeVisible();
    await expect
      .element(screen.getByText("Enter the donor's email."))
      .toBeVisible();

    await screen.getByLabelText(/^Donor name/).fill("Example Foundation");
    await screen.getByLabelText(/^Donor email/).fill("finance@example.org");
    press(screen, "Preview");

    // Step 3: Confirm shows waterfall, notifications, and sends exact derived amounts
    await expect
      .element(screen.getByRole("heading", { name: "Confirm settlement" }))
      .toBeVisible();
    await expect
      .element(screen.getByText("Deposit to nonprofit credit"))
      .toBeVisible();
    expect(preview_params[0]).toMatchObject({
      from: "wire",
      npo_id: "42",
      gross: "1000.00",
      incoming_fee: "3.99",
      intermediary_fee: "0.26",
      net: "995.75",
    });

    // First confirm triggers duplicate reference -> jump back keeps entries and focuses reference
    press(screen, "Confirm");
    await expect
      .element(
        screen.getByText(
          "A donation with this bank transfer reference is already recorded."
        )
      )
      .toBeVisible();
    press(screen, "Edit bank transfer reference");

    const ref_input = screen.getByLabelText(/^Bank transfer reference/);
    await expect.element(ref_input).toHaveValue("TRANSFER-401");
    await expect.element(ref_input).toHaveFocus();
    await ref_input.fill("TRANSFER-401-B");

    // Continue -> Step 2 still holds donor + receipt choice -> Preview -> Confirm succeeds
    press(screen, "Continue");
    await expect
      .element(screen.getByLabelText(/^Donor name/))
      .toHaveValue("Example Foundation");
    press(screen, "Preview");
    await expect
      .element(screen.getByRole("heading", { name: "Confirm settlement" }))
      .toBeVisible();
    // Stale duplicate error must not reappear on fresh preview
    await expect
      .element(
        screen.getByText(
          "A donation with this bank transfer reference is already recorded."
        )
      )
      .not.toBeInTheDocument();

    press(screen, "Confirm");
    await expect
      .element(screen.getByRole("heading", { name: "Settlement created" }))
      .toBeVisible();
    await expect
      .element(
        screen.getByText(
          "Settlement for $995.75 to Freegan Food Foundation has been recorded."
        )
      )
      .toBeVisible();
    expect(posted.at(-1)).toMatchObject({
      from: "wire",
      npo_id: "42",
      gross: "1000.00",
      incoming_fee: "3.99",
      intermediary_fee: "0.26",
      net: "995.75",
      received_on: today,
      receipt_to: "donor",
      reference: "TRANSFER-401-B",
      donor_name: "Example Foundation",
      donor_email: "finance@example.org",
    });
  });

  test("progressive error disclosure separates empty required from invalid values and pins balance errors to whichever amount field caused the shortage", async () => {
    const { Stub } = setup({ fail_first_500: false });
    const screen = await render(
      <Stub initialEntries={["/settlements/create"]} />
    );

    await choose_method(screen, "Wire transfer");
    press(screen, "Continue");

    // Empty required messages only
    await expect.element(screen.getByText("Select a nonprofit.")).toBeVisible();
    await expect
      .element(screen.getByText("Enter the date the bank received the gift."))
      .toBeVisible();
    await expect
      .element(screen.getByText("Enter the posted deposit."))
      .toBeVisible();
    await expect
      .element(screen.getByRole("combobox", { name: /^Nonprofit/ }))
      .toHaveAccessibleDescription("Select a nonprofit.");

    // Tomorrow is rejected while today is accepted
    const tomorrow = add_days_iso(local_today_iso(), 1);
    const [fm, fd, fy] = split_iso(tomorrow);
    await fill_bank_date(screen, fm, fd, fy);

    const posted_input = screen.getByLabelText(/^Posted deposit/);
    const incoming_input = screen.getByLabelText(/^Incoming bank fee/);
    const gross_input = screen.getByLabelText(/^Gross gift/);

    // 1) Gross edited lower -> error pinned to Gross gift
    await posted_input.fill("1005.75");
    await incoming_input.fill("3.99");
    await gross_input.fill("1000.00");
    press(screen, "Continue");

    await expect
      .element(screen.getByText("Date can't be later than today."))
      .toBeVisible();
    await expect.element(gross_input).toHaveAttribute("aria-invalid", "true");
    await expect.element(posted_input).toHaveAttribute("aria-invalid", "false");
    await expect
      .element(
        screen.getByText(
          "Gross gift can't be less than Posted deposit plus Incoming bank fee ($1,009.74)."
        )
      )
      .toBeVisible();

    // 2) Posted deposit edited higher -> error pinned to Posted deposit
    await posted_input.fill("1006.00");
    press(screen, "Continue");
    await expect.element(posted_input).toHaveAttribute("aria-invalid", "true");
    await expect.element(gross_input).toHaveAttribute("aria-invalid", "false");
    await expect
      .element(
        screen.getByText(
          "Posted deposit plus Incoming bank fee ($1,009.99) can't exceed Gross gift ($1,000.00)."
        )
      )
      .toBeVisible();

    // 3) Incoming bank fee edited higher -> error pinned to Incoming bank fee
    await incoming_input.fill("5.00");
    press(screen, "Continue");
    await expect
      .element(incoming_input)
      .toHaveAttribute("aria-invalid", "true");
    await expect.element(posted_input).toHaveAttribute("aria-invalid", "false");
    await expect
      .element(
        screen.getByText(
          "Incoming bank fee plus Posted deposit ($1,011.00) can't exceed Gross gift ($1,000.00)."
        )
      )
      .toBeVisible();
  });

  test("fee-free ACH keeps auto-filled gross, skips donor receipt without requiring donor fields, and confirms pending grant", async () => {
    const { Stub, posted, preview_params } = setup({
      fail_first_500: false,
      preview_data: ach_pending_preview,
    });
    const screen = await render(
      <Stub initialEntries={["/settlements/create"]} />
    );

    const today = local_today_iso();
    const [tm, td, ty] = split_iso(today);

    await choose_method(screen, "ACH");
    await pick_npo(screen, "Freegan", "Freegan Food Foundation");
    await fill_bank_date(screen, tm, td, ty);
    await screen.getByLabelText(/^Bank transfer reference/).fill("ACH-902");
    await screen.getByLabelText(/^Posted deposit/).fill("123.45");
    await screen.getByLabelText(/^Incoming bank fee/).fill("0.00");

    // Gross auto-fills to 123.45 with $0.00 intermediary
    await expect
      .element(screen.getByLabelText(/^Gross gift/))
      .toHaveValue("123.45");
    await expect
      .element(screen.getByLabelText("Intermediary deduction"))
      .toHaveTextContent("$0.00");

    // Editing Gross manually then clicking Reset restores the auto sum
    await screen.getByLabelText(/^Gross gift/).fill("130.00");
    await expect
      .element(screen.getByLabelText("Intermediary deduction"))
      .toHaveTextContent("$6.55");
    press(screen, "Reset to $123.45");
    await expect
      .element(screen.getByLabelText(/^Gross gift/))
      .toHaveValue("123.45");
    await expect
      .element(screen.getByLabelText("Intermediary deduction"))
      .toHaveTextContent("$0.00");

    press(screen, "Continue");
    await expect
      .element(screen.getByRole("button", { name: "Back", exact: true }))
      .toBeVisible();

    // Step 2 Back preserves Step 1 entries
    press(screen, "Back");
    await expect
      .element(screen.getByLabelText(/^Bank transfer reference/))
      .toHaveValue("ACH-902");
    await expect
      .element(screen.getByLabelText(/^Posted deposit/))
      .toHaveValue("123.45");
    press(screen, "Continue");
    await expect
      .element(screen.getByRole("group", { name: /^Tax receipt/ }))
      .toBeVisible();

    // Switching from Send (missing email error) to Do not send clears stale required email error
    await screen.getByLabelText(/Send tax receipt to named donor/).click();
    press(screen, "Preview");
    await expect
      .element(screen.getByText("Enter the donor's email."))
      .toBeVisible();
    await screen.getByLabelText(/Do not send a tax receipt/).click();
    await expect
      .element(screen.getByText("Enter the donor's email."))
      .not.toBeInTheDocument();

    // Malformed email is still rejected even when not sending a receipt
    await screen.getByLabelText(/^Donor email/).fill("bad-email");
    press(screen, "Preview");
    await expect
      .element(screen.getByText("Enter a valid email."))
      .toBeVisible();
    await screen.getByLabelText(/^Donor email/).fill("");

    press(screen, "Preview");

    await expect
      .element(screen.getByRole("heading", { name: "Confirm settlement" }))
      .toBeVisible();
    await expect
      .element(screen.getByText(/held for payout scheduling/))
      .toBeVisible();
    await expect
      .element(
        screen.getByText(
          "No tax receipt: non-direct gift or pending finance review."
        )
      )
      .toBeVisible();
    await expect
      .element(screen.getByText("Recorded as donation date"))
      .toBeVisible();

    // Step 3 Back preserves Step 2 receipt choice
    press(screen, "Back");
    await expect
      .element(screen.getByLabelText(/Do not send a tax receipt/))
      .toBeChecked();
    press(screen, "Preview");
    await expect
      .element(screen.getByRole("heading", { name: "Confirm settlement" }))
      .toBeVisible();

    expect(preview_params[0]).toMatchObject({
      from: "ach",
      npo_id: "42",
      gross: "123.45",
      incoming_fee: "0.00",
      intermediary_fee: "0.00",
      net: "123.45",
    });

    press(screen, "Confirm");
    await expect
      .element(screen.getByRole("heading", { name: "Settlement created" }))
      .toBeVisible();
    expect(posted[0]).toMatchObject({
      from: "ach",
      npo_id: "42",
      gross: "123.45",
      incoming_fee: "0.00",
      intermediary_fee: "0.00",
      net: "123.45",
      received_on: today,
      receipt_to: "none",
      reference: "ACH-902",
      donor_name: "",
      donor_email: "",
    });
  });

  test("switching Cheque -> Wire -> Cheque clears and restores the legacy house email and hides the stepper", async () => {
    const { Stub } = setup({ fail_first_500: false });
    const screen = await render(
      <Stub initialEntries={["/settlements/create"]} />
    );

    // Cheque starts with house placeholder email and no stepper
    await expect
      .element(screen.getByLabelText("Donor email"))
      .toHaveValue("settlement@better.giving");
    await expect
      .element(screen.getByRole("navigation", { name: "Settlement steps" }))
      .not.toBeInTheDocument();

    // Switching to Wire shows stepper and clears house email
    await choose_method(screen, "Wire transfer");
    await expect
      .element(screen.getByRole("navigation", { name: "Settlement steps" }))
      .toBeVisible();

    // Switching back to Cheque hides stepper and restores house email
    await choose_method(screen, "Cheque");
    await expect
      .element(screen.getByRole("navigation", { name: "Settlement steps" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByLabelText("Donor email"))
      .toHaveValue("settlement@better.giving");
  });

  test("bank preview errors surface on Step 2 and clear when stepping back to fix inputs", async () => {
    const { Stub } = setup({
      fail_first_500: false,
      preview_error:
        "Bank and platform fees leave nothing to credit the nonprofit. Check the posted deposit and incoming bank fee.",
    });
    const screen = await render(
      <Stub initialEntries={["/settlements/create"]} />
    );
    const [tm, td, ty] = split_iso(local_today_iso());

    await choose_method(screen, "Wire transfer");
    await pick_npo(screen, "Freegan", "Freegan Food Foundation");
    await fill_bank_date(screen, tm, td, ty);
    await screen.getByLabelText(/^Bank transfer reference/).fill("WIRE-LOW");
    await screen.getByLabelText(/^Posted deposit/).fill("4.00");
    await screen.getByLabelText(/^Incoming bank fee/).fill("96.00");
    press(screen, "Continue");
    await screen.getByLabelText(/Do not send a tax receipt/).click();
    press(screen, "Preview");

    await expect
      .element(screen.getByText(/leave nothing to credit/i))
      .toBeVisible();

    // Stepping back clears the stale preview error
    press(screen, "Back");
    await expect
      .element(screen.getByRole("button", { name: "Continue", exact: true }))
      .toBeVisible();
    press(screen, "Continue");
    await expect
      .element(screen.getByRole("group", { name: /^Tax receipt/ }))
      .toBeVisible();
    await expect
      .element(screen.getByText(/leave nothing to credit/i))
      .not.toBeInTheDocument();
  });

  test("bank settlement confirm retry after 500 reuses the same idempotency key", async () => {
    const { Stub, keys } = setup({
      fail_first_500: true,
      preview_data: ach_pending_preview,
    });
    const screen = await render(
      <Stub initialEntries={["/settlements/create"]} />
    );
    const [tm, td, ty] = split_iso(local_today_iso());

    const enter_ach = async () => {
      await choose_method(screen, "ACH");
      await pick_npo(screen, "Freegan", "Freegan Food Foundation");
      await fill_bank_date(screen, tm, td, ty);
      await screen.getByLabelText(/^Bank transfer reference/).fill("ACH-RETRY");
      await screen.getByLabelText(/^Posted deposit/).fill("123.45");
      await screen.getByLabelText(/^Incoming bank fee/).fill("0.00");
      press(screen, "Continue");
      await screen.getByLabelText(/Do not send a tax receipt/).click();
      press(screen, "Preview");
      await expect
        .element(screen.getByRole("heading", { name: "Confirm settlement" }))
        .toBeVisible();
      press(screen, "Confirm");
    };

    await enter_ach();
    await fail_and_reopen(screen);
    await enter_ach();

    await expect
      .element(screen.getByRole("heading", { name: "Settlement created" }))
      .toBeVisible();
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });

  test("switching from a Cheque preview back to Wire preserves bank entries, clears house email, and completes the bank flow", async () => {
    const { Stub, posted } = setup({
      fail_first_500: false,
      preview_data: wire_preview,
    });
    const screen = await render(
      <Stub initialEntries={["/settlements/create"]} />
    );

    // Start on Wire and enter a bank-only field, then switch to Cheque and preview
    await choose_method(screen, "Wire transfer");
    await screen.getByLabelText(/^Incoming bank fee/).fill("3.99");
    await choose_method(screen, "Cheque");

    await pick_npo(screen, "Freegan", "Freegan Food Foundation");
    await screen.getByLabelText("Net amount (USD)").fill("995.75");
    await screen.getByLabelText("Reference / Grant ID").fill("WIRE-SWAP-1");
    press(screen, "Preview");

    await expect
      .element(screen.getByRole("heading", { name: "Confirm settlement" }))
      .toBeVisible();

    // Go Back and switch to Wire transfer: bank defaults and prior incoming_fee survive
    press(screen, "Back");
    await choose_method(screen, "Wire transfer");
    await expect
      .element(screen.getByLabelText(/^Incoming bank fee/))
      .toHaveValue("3.99");
    await expect
      .element(screen.getByLabelText(/^Posted deposit/))
      .toHaveValue("995.75");

    // Continue without touching received_on validates cleanly instead of throwing
    press(screen, "Continue");
    await expect
      .element(screen.getByText("Enter the date the bank received the gift."))
      .toBeVisible();

    await screen.getByLabelText(/^Gross gift/).fill("1000.00");

    // Complete the switched Wire flow and verify house email was cleared
    const today = local_today_iso();
    const [tm, td, ty] = split_iso(today);
    await fill_bank_date(screen, tm, td, ty);
    press(screen, "Continue");

    await expect.element(screen.getByLabelText(/^Donor email/)).toHaveValue("");
    await screen.getByLabelText(/Do not send a tax receipt/).click();
    press(screen, "Preview");

    await expect
      .element(screen.getByRole("heading", { name: "Confirm settlement" }))
      .toBeVisible();
    press(screen, "Confirm");

    await expect
      .element(screen.getByRole("heading", { name: "Settlement created" }))
      .toBeVisible();
    expect(posted[0]).toMatchObject({
      from: "wire",
      net: "995.75",
      incoming_fee: "3.99",
      intermediary_fee: "0.26",
      gross: "1000.00",
      received_on: today,
      receipt_to: "none",
      reference: "WIRE-SWAP-1",
    });
  });

  test("shows a non-fatal receipt warning with the donation ID when automated receipt delivery fails", async () => {
    const { Stub } = setup({
      fail_first_500: false,
      preview_data: wire_preview,
      receipt_unsent_id: "don-receipt-fallback-1",
    });
    const screen = await render(
      <Stub initialEntries={["/settlements/create"]} />
    );
    const [tm, td, ty] = split_iso(local_today_iso());

    await choose_method(screen, "Wire transfer");
    await pick_npo(screen, "Freegan", "Freegan Food Foundation");
    await fill_bank_date(screen, tm, td, ty);
    await screen.getByLabelText(/^Bank transfer reference/).fill("WIRE-WARN");
    await screen.getByLabelText(/^Posted deposit/).fill("995.75");
    await screen.getByLabelText(/^Incoming bank fee/).fill("3.99");
    press(screen, "Continue");
    await screen.getByLabelText(/Send tax receipt to named donor/).click();
    await screen.getByLabelText(/^Donor name/).fill("Example Foundation");
    await screen.getByLabelText(/^Donor email/).fill("finance@example.org");
    press(screen, "Preview");

    await expect
      .element(screen.getByRole("heading", { name: "Confirm settlement" }))
      .toBeVisible();
    press(screen, "Confirm");

    await expect
      .element(screen.getByRole("heading", { name: "Settlement created" }))
      .toBeVisible();
    const alert = screen.getByRole("alert");
    await expect.element(alert).toBeVisible();
    await expect
      .element(alert.getByText("don-receipt-fallback-1"))
      .toBeVisible();
    await expect
      .element(screen.getByText(/Do not record this transfer again/))
      .toBeVisible();
  });
});

describe("settlement create — second preview", () => {
  test("changing values after Back waits for the new preview instead of opening with the first answer", async () => {
    let release_second = () => {};
    const second_gate = new Promise<void>((r) => {
      release_second = r;
    });
    let loads = 0;

    const first_preview: ISettlementPreview = {
      npo_name: "First Charity",
      fiscal_sponsored: false,
      nav_price: 1,
      txs: [],
    };
    const second_preview: ISettlementPreview = {
      npo_name: "Second Charity",
      fiscal_sponsored: false,
      nav_price: 1,
      txs: [],
    };

    const Stub = createRoutesStub([
      {
        path: "/settlements",
        Component: () => <Outlet />,
        children: [
          {
            path: "create",
            Component: Page as any,
            ErrorBoundary,
            loader: async ({ request }) => {
              const sp = new URL(request.url).searchParams;
              if (!Number(sp.get("net"))) {
                return { preview: null, previews: [], error: null };
              }
              loads++;
              if (loads === 1) {
                return {
                  preview: first_preview,
                  previews: [first_preview],
                  error: null,
                };
              }
              await second_gate;
              return {
                preview: second_preview,
                previews: [second_preview],
                error: null,
              };
            },
            action: async () => ({ ok: true as const }),
          },
        ],
      },
    ]);

    const screen = await render(
      <Stub initialEntries={["/settlements/create"]} />
    );

    await choose_method(screen, "Employer match");
    await screen.getByLabelText("For donation ID").fill("gift-1");
    await screen.getByLabelText("Net amount (USD)").fill("100");
    await screen.getByLabelText("Reference / Grant ID").fill("MATCH #1");
    press(screen, "Preview");

    await expect
      .element(screen.getByRole("heading", { name: "Confirm settlement" }))
      .toBeVisible();
    await expect.element(screen.getByText("First Charity")).toBeVisible();

    press(screen, "Back");
    await expect
      .element(screen.getByRole("heading", { name: "New settlement" }))
      .toBeVisible();

    await screen.getByLabelText("For donation ID").fill("gift-2");
    press(screen, "Preview");

    await vi.waitFor(() => expect(loads).toBe(2));
    // while the second load is in flight, Confirm must not open with the first answer
    expect(
      screen.getByRole("heading", { name: "Confirm settlement" }).query()
    ).toBeNull();
    expect(screen.getByText("First Charity").query()).toBeNull();

    release_second();

    await expect
      .element(screen.getByRole("heading", { name: "Confirm settlement" }))
      .toBeVisible();
    await expect.element(screen.getByText("Second Charity")).toBeVisible();
  });

  test("correcting a refused value previews on the first press", async () => {
    const valid_preview: ISettlementPreview = {
      npo_name: "Freegan Food Foundation",
      fiscal_sponsored: false,
      nav_price: 1,
      txs: [],
    };
    const Stub = createRoutesStub([
      {
        path: "/settlements",
        Component: () => <Outlet />,
        children: [
          {
            path: "create",
            Component: Page as any,
            ErrorBoundary,
            loader: ({ request }) => {
              const sp = new URL(request.url).searchParams;
              const for_id = sp.get("for_donation_id");
              if (!Number(sp.get("net"))) {
                return { preview: null, previews: [], error: null };
              }
              if (for_id === "missing-gift") {
                return {
                  preview: null,
                  previews: [],
                  error: "Donation missing-gift not found",
                };
              }
              return {
                preview: valid_preview,
                previews: [valid_preview],
                error: null,
              };
            },
            action: async () => ({ ok: true as const }),
          },
        ],
      },
    ]);

    const screen = await render(
      <Stub initialEntries={["/settlements/create"]} />
    );

    await choose_method(screen, "Employer match");
    await screen.getByLabelText("For donation ID").fill("missing-gift");
    await screen.getByLabelText("Net amount (USD)").fill("100");
    await screen.getByLabelText("Reference / Grant ID").fill("MATCH #2");
    press(screen, "Preview");

    await expect
      .element(screen.getByText("Donation missing-gift not found"))
      .toBeVisible();

    await screen.getByLabelText("For donation ID").fill("real-gift");
    press(screen, "Preview");

    await expect
      .element(screen.getByRole("heading", { name: "Confirm settlement" }))
      .toBeVisible();
    await expect
      .element(screen.getByText("Freegan Food Foundation"))
      .toBeVisible();
  });

  test("a refused second preview after Back stays on the form and shows the new refusal", async () => {
    const valid_preview: ISettlementPreview = {
      npo_name: "First Charity",
      fiscal_sponsored: false,
      nav_price: 1,
      txs: [],
    };
    const Stub = createRoutesStub([
      {
        path: "/settlements",
        Component: () => <Outlet />,
        children: [
          {
            path: "create",
            Component: Page as any,
            ErrorBoundary,
            loader: ({ request }) => {
              const sp = new URL(request.url).searchParams;
              if (!Number(sp.get("net"))) {
                return { preview: null, previews: [], error: null };
              }
              if (sp.get("for_donation_id") === "bad-gift") {
                return {
                  preview: null,
                  previews: [],
                  error: "Donation bad-gift not found",
                };
              }
              return {
                preview: valid_preview,
                previews: [valid_preview],
                error: null,
              };
            },
            action: async () => ({ ok: true as const }),
          },
        ],
      },
    ]);

    const screen = await render(
      <Stub initialEntries={["/settlements/create"]} />
    );

    await choose_method(screen, "Employer match");
    await screen.getByLabelText("For donation ID").fill("gift-1");
    await screen.getByLabelText("Net amount (USD)").fill("100");
    await screen.getByLabelText("Reference / Grant ID").fill("MATCH #3");
    press(screen, "Preview");

    await expect
      .element(screen.getByRole("heading", { name: "Confirm settlement" }))
      .toBeVisible();
    press(screen, "Back");

    await screen.getByLabelText("For donation ID").fill("bad-gift");
    press(screen, "Preview");

    await expect
      .element(screen.getByText("Donation bad-gift not found"))
      .toBeVisible();
    expect(
      screen.getByRole("heading", { name: "Confirm settlement" }).query()
    ).toBeNull();
  });

  test("stepping Back while a bank preview is in flight does not jump to Confirm when it resolves", async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let loads = 0;

    const Stub = createRoutesStub([
      {
        path: "/settlements",
        Component: () => <Outlet />,
        children: [
          {
            path: "create",
            Component: Page as any,
            ErrorBoundary,
            loader: async ({ request }) => {
              const sp = new URL(request.url).searchParams;
              if (!Number(sp.get("net"))) {
                return { preview: null, previews: [], error: null };
              }
              loads++;
              await gate;
              return {
                preview: wire_preview,
                previews: [wire_preview],
                error: null,
              };
            },
            action: async () => ({ ok: true as const }),
          },
        ],
      },
    ]);

    const screen = await render(
      <Stub initialEntries={["/settlements/create"]} />
    );
    const [tm, td, ty] = split_iso(local_today_iso());

    await choose_method(screen, "Wire transfer");
    await pick_npo(screen, "Freegan", "Freegan Food Foundation");
    await fill_bank_date(screen, tm, td, ty);
    await screen.getByLabelText(/^Bank transfer reference/).fill("WIRE-RACE");
    await screen.getByLabelText(/^Posted deposit/).fill("995.75");
    await screen.getByLabelText(/^Incoming bank fee/).fill("3.99");
    press(screen, "Continue");
    await screen.getByLabelText(/Do not send a tax receipt/).click();
    press(screen, "Preview");

    await vi.waitFor(() => expect(loads).toBe(1));
    press(screen, "Back");
    const cont = screen.getByRole("button", { name: "Continue", exact: true });
    await expect.element(cont).toBeVisible();
    // Continue stays disabled until the in-flight preview fetcher finishes
    await expect.element(cont).toBeDisabled();

    release();
    // once Continue re-enables, the fetcher has settled and effects have run
    await expect.element(cont).toBeEnabled();
    expect(
      screen.getByRole("heading", { name: "Confirm settlement" }).query()
    ).toBeNull();
  });
});
