import { createRoutesStub } from "react-router";
import { describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { with_timezone } from "#/__tests__/fixtures/timezone";
import type { ISubDist } from "$/pg/queries/subscription";
import { since_label } from "./helpers";
import { GiftsTable } from "./table";

const dist = (id: string, amount: number, o: Partial<ISubDist>): ISubDist => ({
  id,
  subscription_id: null,
  date_created: "2026-08-01T00:00:00.000Z",
  amount,
  amount_denom: "USD",
  amount_usd: amount,
  amount_tip: null,
  amount_tip_usd: null,
  amount_fee_allowance_usd: null,
  net: amount - 1,
  settled_net: null,
  fee_base: 0.5,
  fee_fsa: 0.5,
  fee_processing: 0,
  fee_allowance: 0,
  status: "settled",
  donation_status: "settled",
  sttl_date: null,
  ...o,
});

// amounts and nets are distinct per row, so each figure names its row
const dists = [
  dist("d-refunded", 11, { status: "refunded" }),
  dist("d-loss", 22, { status: "refunded_loss" }),
  dist("d-settled", 33, { status: "settled" }),
];

const struck = (cell: Element) => cell.querySelector(".line-through") !== null;

describe("a donor's gifts", () => {
  test("a refunded gift, whether or not the refund was a loss, is struck through; a settled one is not", async () => {
    const Stub = createRoutesStub([
      {
        path: "/",
        Component: () => <GiftsTable dists={dists} subs={[]} />,
      },
    ]);
    const screen = await render(<Stub initialEntries={["/"]} />);
    await expect.element(screen.getByText("$32.00")).toBeVisible();

    // header row first; then date, sub icon, sub tick, amount, fees, net
    const rows = screen.getByRole("row").elements().slice(1);
    expect(rows).toHaveLength(3);
    const marked = rows.map((r) => {
      const cells = r.querySelectorAll("td");
      return [struck(cells[3]), struck(cells[4]), struck(cells[5])];
    });
    expect(marked).toEqual([
      [true, true, true], // refunded
      [true, true, true], // refunded_loss
      [false, false, false], // settled
    ]);
  });
});

describe("a donor's reversed gifts' note", () => {
  async function note_of(o: Partial<ISubDist>) {
    const Stub = createRoutesStub([
      {
        path: "/",
        Component: () => <GiftsTable dists={[dist("d-1", 11, o)]} subs={[]} />,
      },
    ]);
    const screen = await render(<Stub initialEntries={["/"]} />);
    await expect.element(screen.getByText("$10.00")).toBeVisible();
    // the net cell's tooltip is the row's last, past the fees one
    return screen
      .getByRole("button", { name: "More info", exact: true })
      .last();
  }

  test("a cancelled duplicate says Cancelled, not Refunded", async () => {
    const tip = await note_of({
      status: "refunded",
      donation_status: "cancelled",
    });
    await expect.element(tip).toHaveAccessibleDescription(/^Cancelled/);
    await expect.element(tip).toHaveAccessibleDescription(/No refund was made/);
  });

  test.each([
    ["refunded", "refunded"],
    ["refunded_loss", "cancelled"],
    ["settled", "cancelled"],
  ] as const)(
    "a %s dist under a %s donation has no cancelled note",
    async (status, donation_status) => {
      const Stub = createRoutesStub([
        {
          path: "/",
          Component: () => (
            <GiftsTable
              dists={[dist("d-1", 11, { status, donation_status })]}
              subs={[]}
            />
          ),
        },
      ]);
      const screen = await render(<Stub initialEntries={["/"]} />);
      await expect.element(screen.getByText("$10.00")).toBeVisible();
      expect(screen.container.textContent).not.toMatch(/Cancelled/);
    }
  );
});

describe("a donor's gifts' date", () => {
  test("formats the donor's since month in UTC to a reader west of utc", async () => {
    await with_timezone("America/Los_Angeles", async () => {
      expect(
        since_label("2026-01-01T00:30:00.000Z", new Date("2027-03-01"))
      ).toBe("Jan 2026");
    });
  });

  test.each([
    ["settlement date", { sttl_date: "2026-11-30T03:00:00.000Z" }],
    [
      "distribution date when settlement date is absent",
      { sttl_date: null, date_created: "2026-11-30T03:00:00.000Z" },
    ],
  ] as const)(
    "prints the UTC calendar day from %s in a western time zone",
    async (_, dates) => {
      const at = "2026-11-30T03:00:00.000Z";
      await with_timezone("America/Los_Angeles", async () => {
        expect(
          new Intl.DateTimeFormat("en-US", { dateStyle: "medium" }).format(
            new Date(at)
          )
        ).toBe("Nov 29, 2026");

        const Stub = createRoutesStub([
          {
            path: "/",
            Component: () => (
              <GiftsTable dists={[dist("d-utc", 11, dates)]} subs={[]} />
            ),
          },
        ]);
        const screen = await render(<Stub initialEntries={["/"]} />);
        await expect
          .element(
            screen.getByRole("cell", { name: "Nov 30, 2026", exact: true })
          )
          .toBeVisible();
      });
    }
  );
});

describe("a donor's gifts' settled gross and fees", () => {
  async function mount(row: ISubDist) {
    const Stub = createRoutesStub([
      {
        path: "/",
        Component: () => <GiftsTable dists={[row]} subs={[]} />,
      },
    ]);
    const screen = await render(<Stub initialEntries={["/"]} />);
    const cells = screen.getByRole("row").nth(1).getByRole("cell");
    await expect.element(cells.nth(3)).toBeVisible();
    return {
      screen,
      amount: cells.nth(3),
      fees: cells.nth(4),
      net: cells.nth(5),
    };
  }

  test("converted crypto gift displays settled gross, fees, and net", async () => {
    const { amount, fees, net } = await mount(
      dist("d-eth", 0.005, {
        amount_denom: "ETH",
        amount_usd: 13.6,
        fee_base: 0,
        fee_fsa: 0,
        fee_processing: 1.18,
        fee_allowance: 0,
        net: 12.2,
      })
    );
    await expect.element(amount).toMatchTextContent(/\$13\.38/);
    expect(amount.element().textContent).not.toContain("$13.60");
    await expect.element(fees).toHaveTextContent("$1.18");
    await expect.element(net).toHaveTextContent("$12.20");
  });

  test("donor-covered EUR gift excludes covered processing from summary and keeps it in tooltip", async () => {
    const { screen, amount, fees } = await mount(
      dist("d-eur", 100, {
        amount_denom: "EUR",
        amount_usd: 107.04,
        fee_base: 1.61,
        fee_fsa: 1.48,
        fee_processing: 4.47,
        fee_allowance: 4.47,
        net: 103.43,
      })
    );
    await expect.element(amount).toMatchTextContent(/\$106\.52/);
    expect(amount.element().textContent).not.toContain("$107.04");
    const trigger = fees.getByRole("button", { name: "$3.09", exact: true });
    await trigger.click();
    await expect
      .element(screen.getByText("$4.47", { exact: true }))
      .toBeVisible();
  });

  test("zero-fee BTC gift shows settled gross and plain $0.00 without a tooltip", async () => {
    const { amount, fees } = await mount(
      dist("d-btc", 0.0001, {
        amount_denom: "BTC",
        amount_usd: 9.88,
        fee_base: 0,
        fee_fsa: 0,
        fee_processing: 0,
        fee_allowance: 0,
        net: 9.62,
      })
    );
    await expect.element(amount).toMatchTextContent(/\$9\.62/);
    expect(amount.element().textContent).not.toContain("$9.88");
    await expect.element(fees).toHaveTextContent("$0.00");
    expect(fees.getByRole("button").query()).toBeNull();
  });

  test("donor-covered-only processing fee shows $0.00 summary with a tooltip exposing the fee", async () => {
    const { screen, fees } = await mount(
      dist("d-covered-only", 100, {
        amount_usd: 100,
        fee_base: 0,
        fee_fsa: 0,
        fee_processing: 4.47,
        fee_allowance: 4.47,
        net: 100,
      })
    );
    const trigger = fees.getByRole("button", { name: "$0.00", exact: true });
    await trigger.click();
    await expect
      .element(screen.getByText("$4.47", { exact: true }))
      .toBeVisible();
  });

  test("partial-refund cut uses settled_net for gross USD", async () => {
    const { amount } = await mount(
      dist("d-cut", 95, {
        amount_denom: "EUR",
        amount_usd: 105,
        fee_base: 0,
        fee_fsa: 0,
        fee_processing: 3.2,
        fee_allowance: 0,
        net: 60,
        settled_net: 100,
      })
    );
    await expect.element(amount).toMatchTextContent(/\$103\.20/);
  });

  test("falls back to quoted amount_usd when net is null", async () => {
    const { amount } = await mount(
      dist("d-null-net", 15, {
        amount: null,
        amount_usd: 15,
        net: null,
        settled_net: null,
      })
    );
    await expect.element(amount).toMatchTextContent(/\$15\.00/);
  });
});
