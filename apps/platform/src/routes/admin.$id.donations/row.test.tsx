import { createRoutesStub } from "react-router";
import { afterEach, describe, expect, test } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";
import { with_timezone } from "#/__tests__/fixtures/timezone";
import type { IRow } from "./helpers";
import { Row } from "./row";

afterEach(async () => {
  await cleanup();
});

// $15 at 1.5% base + 3% processing: the fees print $0.23 and $0.45, and the
// net is 14.325 before any rounding
const fees = {
  base: 0.225,
  fsa: 0,
  processing: 0.45,
  processing_allowance: 0,
};
const refunded = {
  id: "qa-05",
  date: "2026-08-01T00:00:00.000Z",
  currency: "USD",
  amount: 15,
  amount_usd: 15,
  net_usd: 14.325,
  fees,
  fee_base: fees.base,
  fee_fsa: fees.fsa,
  fee_processing: fees.processing,
  fee_covered_by_donor: false,
  payment_method: "Card",
  frequency: "one-time",
  program_name: "",
  donation_origin: "bg-marketplace",
  donation_origin_id: "",
  donation_origin_tag: "",
  donor_name: "Jane Doe",
  donor_email: "jane@example.com",
  donor_company: "",
  street: "",
  city: "",
  state: "",
  zip_code: "",
  country: "",
  program_id: "",
  recipient_id: 1,
  allocation: { cash: 100, liq: 0, lock: 0 },
  status: "refunded",
} satisfies IRow;

async function mount(row: IRow) {
  const Stub = createRoutesStub([
    {
      path: "/",
      Component: () => (
        <table>
          <tbody>
            <tr>
              <Row {...row} />
            </tr>
          </tbody>
        </table>
      ),
    },
  ]);
  return render(<Stub initialEntries={["/"]} />);
}

describe("a row's date", () => {
  // the export's file and its date range go by the utc day
  test.each(["America/Los_Angeles", "Asia/Manila"] as const)(
    "is the utc day to a reader in %s",
    async (zone) => {
      await with_timezone(zone, async () => {
        for (const time of ["00:30", "23:30"]) {
          const screen = await mount({
            ...refunded,
            status: "settled",
            date: `2026-01-02T${time}:00.000Z`,
          });
          await expect
            .element(screen.getByRole("cell").first())
            .toHaveTextContent("Jan 2, 2026");
          await cleanup();
        }
      });
    }
  );
});

describe("a refunded donation row", () => {
  test("nets the same figure the allocation popover shows", async () => {
    const screen = await mount(refunded);

    const cells = screen.getByRole("cell");
    await expect.element(cells.first()).toBeVisible();
    expect(cells.elements()).toHaveLength(8);
    const alloc_cell = cells.nth(6);
    await expect
      .element(alloc_cell.getByText("$14.32", { exact: true }))
      .toBeVisible();
    const trigger = alloc_cell.getByRole("button", {
      name: "Allocation details for $14.32: Grants 100%",
      exact: true,
    });
    await expect.element(trigger).toBeVisible();
    await trigger.click();

    const dialog = screen.getByRole("dialog", {
      name: "Allocation breakdown",
      exact: true,
    });
    await expect.element(dialog).toBeVisible();
    await expect
      .element(dialog.getByText("Grants", { exact: true }))
      .toBeVisible();
    await expect
      .element(dialog.getByText("100%", { exact: true }))
      .toBeVisible();
    await expect
      .element(dialog.getByText("$14.32", { exact: true }))
      .toBeVisible();

    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(trigger).toHaveFocus();
  });

  test("rounds foreign-currency and crypto gift usd amounts to the nearest cent", async () => {
    const jpy = await mount({
      ...refunded,
      status: "settled",
      currency: "JPY",
      amount: 5000,
      amount_usd: 30.886,
      net_usd: 29.886,
    });
    const jpy_cells = jpy.getByRole("cell");
    await expect.element(jpy_cells.nth(4)).toMatchTextContent("JPY5000$30.89");
    await expect.element(jpy_cells.nth(6)).toHaveTextContent("$29.88");
    await cleanup();

    const btc = await mount({
      ...refunded,
      status: "settled",
      currency: "BTC",
      amount: 0.00015,
      amount_usd: 14.836,
      net_usd: 14.325,
    });
    await expect
      .element(btc.getByRole("cell").nth(4))
      .toMatchTextContent("$14.84");
  });
});

describe("a reversed donation's net", () => {
  async function render_row(row: IRow) {
    const screen = await mount(row);
    const cell = screen.getByRole("cell").nth(6);
    await expect.element(cell).toBeVisible();
    const strike = cell.element().querySelector("s");
    const tip = cell
      .getByRole("button", { name: "More info", exact: true })
      .query();
    return {
      struck:
        strike !== null &&
        getComputedStyle(strike).textDecorationLine === "line-through",
      flagged: tip !== null,
      flag_before_figure:
        tip !== null &&
        strike !== null &&
        Boolean(
          tip.compareDocumentPosition(strike) & Node.DOCUMENT_POSITION_FOLLOWING
        ),
    };
  }

  async function tip_of(row: IRow) {
    const screen = await mount(row);
    const trigger = screen
      .getByRole("cell")
      .nth(6)
      .getByRole("button", { name: "More info", exact: true });
    await expect.element(trigger).toBeVisible();
    return trigger;
  }

  test.each([
    ["refunded", true],
    ["refunded", false],
    ["refunded_loss", false],
  ] as const)(
    "a %s row (cancelled: %s) strikes its net and flags it on the left",
    async (status, cancelled) => {
      expect(await render_row({ ...refunded, status, cancelled })).toEqual({
        struck: true,
        flagged: true,
        flag_before_figure: true,
      });
    }
  );

  test("a cancelled duplicate says Cancelled, not Refunded", async () => {
    const tip = await tip_of({ ...refunded, cancelled: true });
    await expect.element(tip).toHaveAccessibleDescription(/^Cancelled/);
    await expect.element(tip).toHaveAccessibleDescription(/No refund was made/);
    await expect.element(tip).not.toHaveAccessibleDescription(/Refunded/);
  });

  // a cancelled donation's loss dist reads not-cancelled: helpers.test.ts
  test.each(["refunded", "refunded_loss"] as const)(
    "a %s row that isn't cancelled says Refunded",
    async (status) => {
      const tip = await tip_of({ ...refunded, status, cancelled: false });
      await expect.element(tip).toHaveAccessibleDescription("Refunded");
    }
  );

  test("a settled row does neither", async () => {
    expect(await render_row({ ...refunded, status: "settled" })).toEqual({
      struck: false,
      flagged: false,
      flag_before_figure: false,
    });
  });
});

describe("where a donation's net went", () => {
  const settled = { ...refunded, status: "settled" } satisfies IRow;

  test.each([
    ["paid", "Paid out", false],
    ["sending", "Sending to Stripe", false],
    ["paid", "Paid out", true],
    ["reversed", "Fully reversed", true],
    ["kept", "Refunded, owed to Better Giving", true],
    ["not_sent", "Not sent to Stripe", true],
  ] as const)(
    "a stripe-routed donation (%s -> %s, reversed: %s) opens Stripe Connect routing",
    async (stripe_payout, label, is_rev) => {
      const row = {
        ...(is_rev ? refunded : settled),
        stripe_payout,
      } satisfies IRow;
      const screen = await mount(row);
      const cell = screen.getByRole("cell").nth(6);
      await expect
        .element(cell.getByText("$14.32", { exact: true }))
        .toBeVisible();

      const trigger = cell.getByRole("button", {
        name: `Stripe Connect details for $14.32: ${label}`,
        exact: true,
      });
      await expect.element(trigger).toBeVisible();
      expect(trigger.element().querySelector("img")).not.toBeNull();

      const strike = cell.element().querySelector("s");
      expect(
        strike !== null &&
          getComputedStyle(strike).textDecorationLine === "line-through"
      ).toBe(is_rev);

      await trigger.click();
      const dialog = screen.getByRole("dialog", {
        name: "Stripe Connect routing",
        exact: true,
      });
      await expect.element(dialog).toBeVisible();
      await expect
        .element(dialog.getByText("Stripe Connect", { exact: true }))
        .toBeVisible();
      await expect
        .element(dialog.getByText("$14.32", { exact: true }))
        .toBeVisible();
      await expect
        .element(dialog.getByText(label, { exact: true }))
        .toBeVisible();
      expect(dialog.element().querySelector("img")).not.toBeNull();
    }
  );

  test("a pooled donation opens its grants, savings and investments split and closes on outside click", async () => {
    const row = {
      ...settled,
      net_usd: 100,
      allocation: { cash: 50, liq: 30, lock: 20 },
    } satisfies IRow;
    const screen = await mount(row);
    const cell = screen.getByRole("cell").nth(6);
    await expect.element(cell).toHaveTextContent("$100.00");

    const trigger = cell.getByRole("button", {
      name: "Allocation details for $100.00: Grants 50%, Savings 30%, Investments 20%",
      exact: true,
    });
    await expect.element(trigger).toHaveAttribute("aria-expanded", "false");
    await trigger.click();
    await expect.element(trigger).toHaveAttribute("aria-expanded", "true");

    const dialog = screen.getByRole("dialog", {
      name: "Allocation breakdown",
      exact: true,
    });
    await expect.element(dialog).toBeVisible();
    await expect
      .element(dialog.getByText("Grants", { exact: true }))
      .toBeVisible();
    await expect
      .element(dialog.getByText("50%", { exact: true }))
      .toBeVisible();
    await expect
      .element(dialog.getByText("$50.00", { exact: true }))
      .toBeVisible();
    await expect
      .element(dialog.getByText("Savings", { exact: true }))
      .toBeVisible();
    await expect
      .element(dialog.getByText("30%", { exact: true }))
      .toBeVisible();
    await expect
      .element(dialog.getByText("$30.00", { exact: true }))
      .toBeVisible();
    await expect
      .element(dialog.getByText("Investments", { exact: true }))
      .toBeVisible();
    await expect
      .element(dialog.getByText("20%", { exact: true }))
      .toBeVisible();
    await expect
      .element(dialog.getByText("$20.00", { exact: true }))
      .toBeVisible();

    await screen.getByRole("cell").first().click();
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(trigger).toHaveAttribute("aria-expanded", "false");
  });
});
