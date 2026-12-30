import { createRoutesStub } from "react-router";
import { describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import {
  type IFundraiserRow,
  type IMyCampaignRow,
  type IMyCampaigns,
  MyCampaigns,
} from "./page";

const campaign = (x: Partial<IMyCampaignRow>): IMyCampaignRow => ({
  id: x.name ?? "a",
  status: "live",
  name: "Winter Meals",
  npo_name: "Riverside Food Bank",
  image: null,
  ends_at: null,
  raised: null,
  goal: null,
  created_at: "2026-11-01T00:00:00.000Z",
  ...x,
});

const fund = (x: Partial<IFundraiserRow>): IFundraiserRow => ({
  id: "f1",
  name: "Older fund",
  logo: "",
  banner: "",
  expiration: null,
  active: true,
  donation_total_usd: 50,
  target: undefined,
  created_at: "2025-01-01T00:00:00.000Z",
  ...x,
});

const open = (props: Partial<IMyCampaigns>) => {
  const Stub = createRoutesStub([
    {
      path: "/",
      Component: () => (
        <MyCampaigns
          campaigns={[]}
          funds={[]}
          now="2026-12-01T00:00:00.000Z"
          {...props}
        />
      ),
    },
  ]);
  return render(<Stub initialEntries={["/"]} />);
};

const names = (screen: Awaited<ReturnType<typeof open>>) =>
  screen
    .getByRole("rowheader")
    .elements()
    .map((x) => x.querySelector("a")?.textContent);

describe("my campaigns", () => {
  test.each([
    ["draft", "Draft", "Edit", "/dashboard/funds/c1/edit"],
    ["waiting", "Waiting for approval", "View", "/dashboard/funds/c1"],
    ["declined", "Declined", "Edit", "/dashboard/funds/c1"],
    ["live", "Live", "View", "/dashboard/funds/c1"],
    ["changes_waiting", "Changes waiting", "View", "/dashboard/funds/c1"],
    ["ended", "Ended", "View", "/dashboard/funds/c1"],
  ] as const)(
    "a %s campaign says so and leads on",
    async (status, word, action, to) => {
      const screen = await open({
        campaigns: [campaign({ id: "c1", status })],
      });
      const row = screen.getByRole("row", { name: "Winter Meals" });
      await expect.element(row.getByText(word, { exact: true })).toBeVisible();
      await expect
        .element(
          row.getByRole("link", { name: `${action} Winter Meals`, exact: true })
        )
        .toHaveAttribute("href", to);
      await expect
        .element(row.getByRole("link", { name: "Winter Meals", exact: true }))
        .toHaveAttribute("href", to);
    }
  );

  test("older fundraisers fall in by age beside live and ended campaigns", async () => {
    const screen = await open({
      campaigns: [
        campaign({ name: "Turned down", status: "declined" }),
        campaign({ name: "Newer live", status: "live" }),
        campaign({
          name: "Oldest live",
          status: "live",
          created_at: "2024-01-01T00:00:00.000Z",
        }),
        campaign({ name: "Over", status: "ended" }),
      ],
      funds: [
        fund({ id: "f1", name: "Open fund" }),
        fund({ id: "f2", name: "Closed fund", active: false }),
        fund({
          id: "f3",
          name: "Expired fund",
          expiration: "2026-01-31T00:00:00.000Z",
          created_at: "2025-02-01T00:00:00.000Z",
        }),
      ],
    });
    expect(names(screen)).toEqual([
      "Turned down",
      "Newer live",
      "Open fund",
      "Oldest live",
      "Over",
      "Expired fund",
      "Closed fund",
    ]);
  });

  test("an older fundraiser opens its own page, and is edited while it is open", async () => {
    const screen = await open({
      funds: [
        fund({ id: "f1", name: "Open fund" }),
        fund({ id: "f2", name: "Closed fund", active: false }),
      ],
    });
    await expect
      .element(screen.getByRole("link", { name: "View Open fund" }))
      .toHaveAttribute("href", "/campaigns/f1");
    await expect
      .element(screen.getByRole("link", { name: "Edit Open fund" }))
      .toHaveAttribute("href", "/campaigns/f1/edit");
    await expect
      .element(screen.getByRole("link", { name: "View Closed fund" }))
      .toHaveAttribute("href", "/campaigns/f2");
    expect(
      screen.getByRole("link", { name: "Edit Closed fund" }).query()
    ).toBeNull();
  });

  test("an empty list tells where campaigns come from", async () => {
    const screen = await open({});
    await expect.element(screen.getByText("No campaigns yet")).toBeVisible();
    await expect
      .element(
        screen.getByText(
          "Campaigns you start on a nonprofit's site show up here."
        )
      )
      .toBeVisible();
    expect(
      screen.getByRole("link", { name: "Start a campaign" }).query()
    ).toBeNull();
  });
});
