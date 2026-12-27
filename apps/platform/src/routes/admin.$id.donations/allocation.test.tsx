import { createRoutesStub, Outlet, redirect } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";

vi.mock("remix-client-cache", () => ({
  CacheRoute: (Component: any) => Component,
  createClientLoaderCache: () => undefined,
}));
vi.mock("#/routes/admin.$id.donations/api", () => ({
  loader: () => null,
  action: () => null,
}));

import { layer_ready } from "#/__tests__/fixtures/layer-ready";
import { reset_viewport } from "#/__tests__/fixtures/viewport";
import EditAllocation from "#/routes/admin.$id.donations.edit-alloc/route";
import type { IAllocation } from "@/donations";
import Donations from "./route";

afterEach(async () => {
  await cleanup();
  await reset_viewport();
});

type TScreen = Awaited<ReturnType<typeof render>>;

interface IOpen {
  size: [number, number];
  /** opens the modal's own url instead of the page's */
  in_modal?: boolean;
}

/** the donations page over an npo whose saved split is `allocation` */
async function open_page(
  allocation: IAllocation,
  { size, in_modal }: IOpen
): Promise<TScreen> {
  await page.viewport(...size);
  let saved = allocation;
  const Stub = createRoutesStub([
    {
      id: "routes/admin.$id",
      path: "/admin/:id",
      Component: Outlet,
      HydrateFallback: () => null,
      loader: () => ({ id: 1, endow: { allocation: saved } }),
      children: [
        {
          path: "donations",
          Component: Donations,
          loader: () => ({ items: [] }),
          action: async ({ request }: { request: Request }) => {
            saved = (await request.json()).allocation;
            return redirect(".");
          },
          children: [
            {
              path: "edit-alloc",
              Component: EditAllocation,
              loader: () => null,
            },
          ],
        },
      ],
    },
  ] as any);
  const url = `/admin/1/donations${in_modal ? "/edit-alloc" : ""}`;
  return render(<Stub initialEntries={[url]} />);
}

const desktop: IOpen["size"] = [1440, 900];
const phone: IOpen["size"] = [375, 667];

const shows_split = async (s: TScreen, pcts: string[]) => {
  for (const pct of pcts) {
    await expect.element(s.getByText(pct, { exact: true })).toBeVisible();
  }
};

const press = (s: TScreen, role: "radio" | "button", name: string) =>
  (s.getByRole(role, { name }).element() as HTMLElement).click();

describe("the donations page's allocation", () => {
  test.each([
    { where: "the table's heading", size: desktop },
    { where: "the button over a narrow table", size: phone },
  ])(
    "$where names the split, opens it, and has focus back on close",
    async ({ size }) => {
      const screen = await open_page({ cash: 95, liq: 5, lock: 0 }, { size });

      // strict: the page shows only one way in at a time
      const donut = screen.getByRole("link", {
        name: "Edit allocation: Grants 95%, Savings 5%, Investments 0%",
      });
      await expect.element(donut).toBeInViewport({ ratio: 1 });
      // the donut's name stays out of its column's. vitest's locators read a
      // `th` with no `scope` as a cell
      await expect
        .element(screen.getByRole("cell", { name: "Allocation", exact: true }))
        .toBeInTheDocument();

      await donut.click();
      await expect
        .element(screen.getByRole("dialog", { name: "Choose allocation" }))
        .toBeVisible();
      await expect.element(screen.getByRole("switch")).toBeChecked();
      await shows_split(screen, ["95%", "5%", "0%"]);

      await layer_ready();
      await userEvent.keyboard("{Escape}");
      await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
      await expect.element(donut).toHaveFocus();
    }
  );

  test("a preset picked on a custom split fills the sliders, and saving it redraws the donut", async () => {
    const screen = await open_page(
      { cash: 95, liq: 5, lock: 0 },
      { size: desktop, in_modal: true }
    );
    await shows_split(screen, ["95%", "5%", "0%"]);

    press(screen, "radio", "Immediate Impact");
    await shows_split(screen, ["75%", "25%", "0%"]);
    await expect.element(screen.getByRole("switch")).toBeChecked();

    press(screen, "button", "Save");
    await expect
      .element(
        screen.getByRole("link", {
          name: "Edit allocation: Grants 75%, Savings 25%, Investments 0%",
        })
      )
      .toBeVisible();
    await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
  });

  test("a saved preset below the modal's cut is in view as it opens", async () => {
    const screen = await open_page(
      { cash: 75, liq: 25, lock: 0 },
      { size: phone, in_modal: true }
    );
    await expect
      .element(screen.getByRole("radio", { name: "Immediate Impact" }))
      .toBeChecked();
    await expect
      .element(screen.getByText("75% Grant, 25% Savings"))
      .toBeInViewport({ ratio: 1 });
    await expect.element(screen.getByRole("switch")).toHaveFocus();
  });

  test("from 100% grants the keyboard moves the split and gets past the sliders", async () => {
    const screen = await open_page(
      { cash: 100, liq: 0, lock: 0 },
      { size: desktop, in_modal: true }
    );
    await expect.element(screen.getByRole("switch")).toHaveFocus();

    const grant = screen.getByRole("slider", { name: "Grant" });
    await userEvent.tab();
    await expect.element(grant).toHaveFocus();
    await userEvent.tab();
    await expect
      .element(screen.getByRole("radio", { name: "Endowment Builder" }))
      .toHaveFocus();

    await userEvent.tab({ shift: true });
    await expect.element(grant).toHaveFocus();
    await userEvent.keyboard("{ArrowLeft}");
    await shows_split(screen, ["99%", "1%", "0%"]);
    await expect
      .element(screen.getByRole("slider", { name: "Savings" }))
      .toHaveAttribute("aria-valuetext", "1%");
  });
});
