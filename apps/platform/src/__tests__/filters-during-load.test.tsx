import type { ComponentType } from "react";
import {
  createRoutesStub,
  Link,
  useNavigate,
  useNavigation,
} from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";

vi.mock("remix-client-cache", () => ({
  CacheRoute: (Component: any) => Component,
  createClientLoaderCache: () => undefined,
}));
vi.mock("#/routes/dashboard.donations._index/api", () => ({
  loader: () => null,
}));
vi.mock("#/routes/dashboard.forms/api", () => ({ loader: () => null }));
vi.mock("#/routes/platform.applications/api", () => ({ loader: () => null }));
vi.mock("#/routes/platform.banking-applications/api", () => ({
  loader: () => null,
}));
vi.mock("#/routes/platform.owed/api", () => ({
  loader: () => null,
  action: () => null,
}));
vi.mock("#/routes/platform.redeem-requests/api", () => ({
  loader: () => null,
}));
vi.mock("#/routes/dashboard.subscriptions/api", () => ({
  loader: () => null,
}));
vi.mock("#/.server/npos", () => ({ get_npos: () => null }));

import { reset_viewport } from "#/__tests__/fixtures/viewport";
import MarketplaceFilter from "#/routes/_app.marketplace.filter/route";
import Marketplace from "#/routes/_app.marketplace/route";
import DonorDonations from "#/routes/dashboard.donations._index/route";
import DonorForms from "#/routes/dashboard.forms/route";
import Subscriptions from "#/routes/dashboard.subscriptions/route";
import Applications from "#/routes/platform.applications/route";
import BankingApplications from "#/routes/platform.banking-applications/route";
import Owed from "#/routes/platform.owed/route";
import RedeemRequests from "#/routes/platform.redeem-requests/route";

afterEach(async () => {
  await cleanup();
  await reset_viewport();
});

type TScreen = Awaited<ReturnType<typeof render>>;

interface IOptions {
  path?: string;
  /** a route rendered at `filter` under the page */
  child?: ComponentType<any>;
}

/** what a test reads and presses beside the page */
function Around() {
  const { state } = useNavigation();
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="nav-state">{state}</output>
      <Link to="/other">Other page</Link>
      <button type="button" onClick={() => navigate(-1)}>
        Back
      </button>
    </>
  );
}
const lands = (s: TScreen) =>
  expect.element(s.getByTestId("nav-state")).toHaveTextContent("idle");

/** the page over a server that answers the first load, then holds every later
 *  one until `answer`. `asked` lists the filters each load asked for. Back
 *  goes to the other page. */
async function open_page(
  Page: ComponentType<any>,
  entry: string,
  { path = "/list", child }: IOptions = {}
) {
  await page.viewport(1440, 900);
  const asked: string[] = [];
  let answer = () => {};
  const answered = new Promise<void>((r) => {
    answer = r;
  });
  const Stub = createRoutesStub([
    {
      path,
      Component: (props: any) => (
        <>
          <Page {...props} />
          <Around />
        </>
      ),
      HydrateFallback: () => null,
      loader: async ({ request }: { request: Request }) => {
        const { search, searchParams: p } = new URL(request.url);
        asked.push(decodeURIComponent(search));
        if (asked.length > 1) await answered;
        return {
          items: [],
          subs: [],
          user: {},
          status: p.get("status") ?? "all",
          party: p.get("party") ?? "all",
          sort: p.get("sort") ?? "date",
          dir: p.get("dir") ?? "desc",
        };
      },
      children: child ? [{ path: "filter", Component: child }] : undefined,
    },
    {
      path: "/other",
      Component: () => <p>the other page</p>,
      loader: () => answered,
    },
  ] as any);
  const screen = await render(<Stub initialEntries={["/other", entry]} />);
  return { screen, asked, answer: () => answer() };
}

/** a filter's list: how to pick an option, and where the choice shows */
interface IChoice {
  pick: (s: TScreen, option: string) => Promise<unknown>;
  shows: (s: TScreen, option: string) => Promise<unknown>;
}

/** ticks in the list under a column's header, which stays open between them */
const column_filter: IChoice = {
  pick: async (s, option) => {
    const box = s.getByRole("menuitemcheckbox", { name: option, exact: true });
    if (!box.query())
      await s.getByRole("button", { name: /^Status filter/ }).click();
    await box.click();
  },
  shows: (s, option) =>
    expect
      .element(s.getByRole("button", { name: `Status filter: ${option}` }))
      .toBeInTheDocument(),
};
const menu: IChoice = {
  pick: async (s, option) => {
    await s.getByRole("combobox").click();
    await s.getByRole("option", { name: option, exact: true }).click();
  },
  shows: (s, option) =>
    expect.element(s.getByRole("combobox")).toHaveTextContent(option),
};
const tabs: IChoice = {
  pick: (s, option) =>
    s.getByRole("tab", { name: option, exact: true }).click(),
  shows: (s, option) =>
    expect
      .element(s.getByRole("tab", { name: option, exact: true }))
      .toHaveAttribute("aria-selected", "true"),
};

describe("a table filter while the list is still loading", () => {
  test.each<
    [
      string,
      ComponentType<any>,
      IChoice,
      { first: string; second: string; all: string; asks: string },
    ]
  >([
    [
      "donor donations status",
      DonorDonations,
      column_filter,
      {
        first: "Refunded",
        second: "Failed",
        all: "All statuses",
        asks: "?status=failed",
      },
    ],
    [
      "donor donation forms status",
      DonorForms,
      menu,
      {
        first: "Active",
        second: "Inactive",
        all: "All",
        asks: "?status=inactive",
      },
    ],
    [
      "amounts owed party",
      Owed,
      menu,
      {
        first: "Nonprofits",
        second: "Referrers",
        all: "All parties",
        asks: "?party=referrer",
      },
    ],
    [
      "redemption requests status",
      RedeemRequests,
      menu,
      {
        first: "final",
        second: "cancelled",
        all: "pending",
        asks: "?status=cancelled",
      },
    ],
    [
      "recurring donations tabs",
      Subscriptions,
      tabs,
      {
        first: "Cancelled",
        second: "All",
        all: "Active",
        asks: "?status=all",
      },
    ],
  ])(
    "%s shows each choice at the press and lands on the last",
    async (_, Page, choice, { first, second, all, asks }) => {
      const { screen, asked, answer } = await open_page(Page, "/list");
      await choice.shows(screen, all);

      await choice.pick(screen, first);
      await choice.shows(screen, first);
      await choice.pick(screen, all);
      await choice.shows(screen, all);
      await choice.pick(screen, second);
      await choice.shows(screen, second);
      expect(asked.at(-1)).toBe(asks);

      answer();
      await lands(screen);
      await choice.shows(screen, second);
    }
  );

  test("amounts owed keeps the party picked just before a sort", async () => {
    const { screen, asked } = await open_page(Owed, "/list");

    await menu.pick(screen, "Nonprofits");
    await screen.getByRole("button", { name: /outstanding/i }).click();

    expect(asked.at(-1)).toBe("?party=npo&sort=outstanding&dir=desc");
    await menu.shows(screen, "Nonprofits");
  });

  test("a filter keeps its choice until another page has replaced it", async () => {
    const { screen, answer } = await open_page(Owed, "/list?party=npo");
    const box = screen.getByRole("combobox").element();
    const shown = new Set<string | null>();
    new MutationObserver(() => shown.add(box.textContent)).observe(box, {
      childList: true,
      characterData: true,
      subtree: true,
    });

    await screen.getByRole("link", { name: "Other page" }).click();
    await expect
      .element(screen.getByTestId("nav-state"))
      .toHaveTextContent("loading");
    await menu.shows(screen, "Nonprofits");
    answer();
    await expect.element(screen.getByText("the other page")).toBeVisible();

    expect([...shown]).toEqual([]);
  });

  test("a pick undone during the load leaves no extra step for Back", async () => {
    const { screen, answer } = await open_page(Owed, "/list");

    await menu.pick(screen, "Nonprofits");
    await menu.pick(screen, "All parties");
    answer();
    await lands(screen);
    await screen.getByRole("button", { name: "Back" }).click();

    await expect.element(screen.getByText("the other page")).toBeVisible();
  });
});

test("Back from filtered donations leaves the page, whatever was ticked", async () => {
  const { screen, answer } = await open_page(DonorDonations, "/list");
  await column_filter.pick(screen, "Refunded");
  await column_filter.pick(screen, "Failed");
  answer();
  await lands(screen);
  await userEvent.keyboard("{Escape}");
  await screen.getByRole("button", { name: "Back" }).click();

  await expect.element(screen.getByText("the other page")).toBeVisible();
});

describe("marketplace filters while the list is still loading", () => {
  const in_dialog = () =>
    open_page(Marketplace, "/marketplace/filter", {
      path: "/marketplace",
      child: MarketplaceFilter,
    });

  test("every tick in the dialog shows at the press, counts, and outlasts closing it", async () => {
    const { screen, asked, answer } = await in_dialog();
    const pill = (name: string) =>
      screen.getByRole("button", { name, exact: true, pressed: true });

    for (const name of ["Hospital", "University", "Required"]) {
      await screen.getByRole("button", { name, exact: true }).first().click();
      await expect.element(pill(name).first()).toBeInTheDocument();
    }
    // untick one of them, all inside the same load
    await pill("Hospital").click();
    await expect.element(pill("Hospital")).not.toBeInTheDocument();
    await screen.getByRole("link", { name: "Close filters" }).click();
    // still open under the held load, and still showing what was ticked
    await expect.element(pill("University")).toBeInTheDocument();
    expect(asked.at(-1)).toBe("?kyc_only=true&endow_designation=University");

    answer();
    await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "University", exact: true }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "KYC", exact: true }))
      .toBeVisible();
  });

  test("countries picked one after another all count", async () => {
    const { screen, asked } = await in_dialog();
    const combo = screen.getByRole("combobox");

    for (const name of ["Italy", "Spain"]) {
      await combo.fill(name);
      await screen.getByRole("option", { name }).click();
    }

    await vi.waitFor(() => expect(asked.at(-1)).toBe("?countries=Italy,Spain"));
  });

  test("each chip goes at the press, and the Filters link leaves it out", async () => {
    const { screen, asked } = await open_page(
      Marketplace,
      "/marketplace?countries=France,Italy,Spain&endow_designation=Hospital",
      { path: "/marketplace" }
    );
    const chip = (name: string) =>
      screen.getByRole("button", { name, exact: true });

    for (const name of ["France", "Hospital"]) {
      await chip(name).click();
      await expect.element(chip(name)).not.toBeInTheDocument();
    }
    expect(asked.at(-1)).toBe("?countries=Italy,Spain");
    await expect
      .element(screen.getByRole("link", { name: "Filters" }))
      .toHaveAttribute("href", "/marketplace/filter?countries=Italy%2CSpain");

    await chip("Clear all").click();
    await expect.element(chip("Italy")).not.toBeInTheDocument();
  });
});

describe("a filter form while the list is still loading", () => {
  const open_form = (s: TScreen) =>
    s.getByRole("button", { name: "Filter", exact: true }).click();
  const press = (s: TScreen, name: string) =>
    s.getByRole("button", { name }).click();
  const status = (s: TScreen) => s.getByLabelText("Application Status");

  test("applications: Apply keeps the search that is still loading, and the box keeps what is typed next", async () => {
    const { screen, asked, answer } = await open_page(Applications, "/list");
    const box = screen.getByPlaceholder("Search applications");

    await box.fill("river");
    await userEvent.keyboard("{Enter}");
    await open_form(screen);
    await status(screen).click();
    await screen.getByRole("option", { name: "Approved" }).click();
    await press(screen, "Apply filters");

    await vi.waitFor(() => expect(asked.at(-1)).toBe("?query=river&status=03"));

    await box.fill("river bank");
    answer();
    await lands(screen);
    await expect.element(box).toHaveValue("river bank");
  });

  test.each([
    ["applications", Applications, "?status=03", "All"],
    ["banking applications", BankingApplications, "?status=approved", "Under"],
  ])(
    "%s: the form is back at its defaults as soon as Reset is pressed",
    async (_, Page, search, fresh) => {
      const { screen } = await open_page(Page, `/list${search}`);
      await open_form(screen);
      await expect.element(status(screen)).toMatchTextContent("Approved");

      await press(screen, "Reset filters");
      await open_form(screen);

      await expect.element(status(screen)).toMatchTextContent(fresh);
    }
  );

  test("banking applications: an ID typed while an earlier Apply loads outlasts its landing", async () => {
    const { screen, asked, answer } = await open_page(
      BankingApplications,
      "/list"
    );
    await open_form(screen);
    await status(screen).click();
    await screen.getByRole("option", { name: "Approved" }).click();
    await press(screen, "Apply filters");
    await vi.waitFor(() => expect(asked.at(-1)).toBe("?status=approved"));

    await open_form(screen);
    await screen.getByLabelText("Endowment ID").fill("7");
    // the rows on screen are still the old filter's, and so is their text
    await expect
      .element(screen.getByText("No under review banking applications found"))
      .toBeInTheDocument();
    answer();
    await expect
      .element(screen.getByText("No approved banking applications found"))
      .toBeInTheDocument();
    await expect
      .element(screen.getByLabelText("Endowment ID"))
      .toHaveValue("7");

    await press(screen, "Apply filters");
    await vi.waitFor(() =>
      expect(asked.at(-1)).toBe("?status=approved&endowmentID=7")
    );
  });
});
