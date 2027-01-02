import { createRoutesStub } from "react-router";
import { describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { with_timezone } from "#/__tests__/fixtures/timezone";
import type { IRow } from "../helpers";
import { Table } from "../table";

const row = (o: Partial<IRow>): IRow => ({
  id: "don-001",
  date: "2025-01-01",
  status: "settled",
  currency: "USD",
  amount: 25,
  usd_value: 25,
  payment_method: "card",
  frequency: "one-time",
  recipient_id: "1",
  recipient_name: "Test NPO",
  recipient_type: "npo",
  via_id: "stripe:card",
  ...o,
});

async function render_table(items: IRow[]) {
  const Stub = createRoutesStub([
    {
      path: "/dashboard/donations",
      Component: () => <Table items={items} />,
    },
  ]);
  return await render(<Stub initialEntries={["/dashboard/donations"]} />);
}

test("my donations: the columns, in order", async () => {
  const screen = await render_table([
    row({ date: "2025-01-01T00:00:00.000Z" }),
  ]);
  await expect.element(screen.getByText("Test NPO")).toBeVisible();
  const text = (cells: "th" | "td") =>
    [...screen.container.querySelectorAll(cells)].map((x) => x.textContent);

  expect(text("th")).toEqual([
    "Date",
    "Status",
    "Recipient",
    "Amount",
    "Method",
    "",
  ]);
  expect(text("td").slice(0, 3)).toEqual([
    "Jan 1, 2025",
    "Settled",
    "Test NPO",
  ]);
});

describe("my donations — the row's receipt control", () => {
  test.each(["stripe:card", "chariot"] as const)(
    "a settled %s row links to its receipt",
    async (via_id) => {
      const screen = await render_table([row({ status: "settled", via_id })]);
      await expect
        .element(screen.getByRole("link", { name: "View receipt" }))
        .toBeInTheDocument();
    }
  );

  test.each(["daf", "match"] as const)(
    "a settled %s row hides the receipt control",
    async (via_id) => {
      const screen = await render_table([row({ status: "settled", via_id })]);
      await expect.element(screen.getByText("Test NPO")).toBeVisible();
      expect(
        screen.getByRole("link", { name: "View receipt" }).query()
      ).toBeNull();
    }
  );

  test("dates a row by its UTC calendar day in a western time zone", async () => {
    const at = "2026-11-30T03:00:00.000Z";
    await with_timezone("America/Los_Angeles", async () => {
      expect(
        new Intl.DateTimeFormat("en-US", { dateStyle: "medium" }).format(
          new Date(at)
        )
      ).toBe("Nov 29, 2026");

      const screen = await render_table([row({ date: at })]);
      await expect
        .element(
          screen.getByRole("cell", { name: "Nov 30, 2026", exact: true })
        )
        .toBeVisible();
    });
  });

  test.each(["refunded", "refunded_loss"] as const)(
    "a %s row offers no receipt, and no bank verification from its old intent",
    async (status) => {
      // a stripe bank payment keeps its verification link in via_extra
      // after it settles and is refunded
      const screen = await render_table([
        row({
          status,
          via_id: "stripe:us_bank_account",
          via_extra: "https://verify.example/x",
        }),
      ]);
      await expect.element(screen.getByText("Test NPO")).toBeVisible();
      expect(
        screen.getByRole("link", { name: "View receipt" }).query()
      ).toBeNull();
      expect(screen.getByText("Verify Bank").query()).toBeNull();
    }
  );
});

describe("my donations — stripe bank verification link", () => {
  const bank_row = (status: IRow["status"]) =>
    row({
      status,
      via_id: "stripe:us_bank_account",
      via_extra: "https://verify.example/x",
    });

  test("an intent bank row links to its microdeposit verification", async () => {
    const screen = await render_table([bank_row("intent")]);
    await expect
      .element(screen.getByRole("link", { name: "Verify Bank" }))
      .toHaveAttribute("href", "https://verify.example/x");
  });

  test.each(["failed", "cancelled", "expired", "confirmed"] as const)(
    "a %s bank row keeps its old link in via_extra but offers no verification",
    async (status) => {
      const screen = await render_table([bank_row(status)]);
      await expect.element(screen.getByText("Test NPO")).toBeVisible();
      expect(screen.getByText("Verify Bank").query()).toBeNull();
    }
  );
});

describe("my donations — a refunded gift's amount", () => {
  // text-decoration is not inherited, so the strike sits on some element
  // between the figure and its cell
  const struck = (cell: Element) =>
    [cell, ...cell.querySelectorAll("*")].some((el) =>
      getComputedStyle(el).textDecorationLine.includes("line-through")
    );

  test.each(["refunded", "refunded_loss"] as const)(
    "a %s row strikes its amount",
    async (status) => {
      const screen = await render_table([row({ status })]);
      const amount = screen.getByRole("row").nth(1).getByRole("cell").nth(3);
      await expect.element(amount).toBeVisible();
      expect(struck(amount.element())).toBe(true);
    }
  );

  test("a settled row does not", async () => {
    const screen = await render_table([row({ status: "settled" })]);
    const amount = screen.getByRole("row").nth(1).getByRole("cell").nth(3);
    await expect.element(amount).toBeVisible();
    expect(struck(amount.element())).toBe(false);
  });
});

describe("my donations: a pledged gift of stock", () => {
  test("shows no amount until it is settled", async () => {
    const screen = await render_table([
      row({
        status: "intent",
        via_id: "stocks",
        amount: null,
        usd_value: null,
      }),
    ]);
    const amount = screen.getByRole("row").nth(1).getByRole("cell").nth(3);
    await expect.element(amount).toHaveTextContent("—one-time");
  });
});

describe("my donations: a cancelled duplicate", () => {
  test("strikes its amount and tells the donor no refund was made", async () => {
    const screen = await render_table([
      row({ status: "cancelled", dist_status: "refunded" }),
    ]);
    const cells = screen.getByRole("row").nth(1).getByRole("cell");
    await expect.element(cells.nth(1)).toBeVisible();
    expect(cells.nth(1).element().firstElementChild?.textContent).toBe(
      "Cancelled"
    );
    const figure = cells.nth(3).element().querySelector("*") as Element;
    const struck = [figure, ...figure.querySelectorAll("*")].some((el) =>
      getComputedStyle(el).textDecorationLine.includes("line-through")
    );
    expect(struck).toBe(true);
    const tip = cells.nth(1).getByRole("button", { name: "More info" });
    await expect.element(tip).toHaveAccessibleDescription(/Recorded twice/);
    await expect.element(tip).toHaveAccessibleDescription(/No refund was made/);
  });

  // a cancelled DAF grant or a checkout a campaign's close shut has no dist;
  // a refunded_loss dist did refund
  test.each([null, "refunded_loss"] as const)(
    "a cancelled donation with dist %s reads plain Cancelled: no note, no strike",
    async (dist_status) => {
      const screen = await render_table([
        row({ status: "cancelled", dist_status }),
      ]);
      const cells = screen.getByRole("row").nth(1).getByRole("cell");
      await expect.element(cells.nth(1)).toBeVisible();
      expect(cells.nth(1).element().textContent).toBe("Cancelled");
      expect(cells.nth(1).element().querySelector("svg")).toBeNull();
      const figure = cells.nth(3).element().querySelector("*") as Element;
      const struck = [figure, ...figure.querySelectorAll("*")].some((el) =>
        getComputedStyle(el).textDecorationLine.includes("line-through")
      );
      expect(struck).toBe(false);
    }
  );

  test("a refunded row still says Refunded, with no cancelled note", async () => {
    const screen = await render_table([row({ status: "refunded" })]);
    const status = screen.getByRole("row").nth(1).getByRole("cell").nth(1);
    await expect.element(status).toBeVisible();
    expect(status.element().firstElementChild?.textContent).toBe("Refunded");
    expect(status.element().querySelector("svg")).toBeNull();
  });
});
