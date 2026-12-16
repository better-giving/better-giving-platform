import { createRoutesStub } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";

vi.mock("remix-client-cache", () => ({
  CacheRoute: (Component: any) => Component,
  createClientLoaderCache: () => undefined,
}));
vi.mock("./api", () => ({ loader: () => null }));

import { reset_viewport } from "#/__tests__/fixtures/viewport";
import type { LoaderData } from "./api";
import Subscriptions from "./route";

const data: LoaderData = {
  subs: [
    {
      id: "sub-1",
      to_npo_id: 42,
      to_fund_id: null,
      to_name: "Casa Esperanza Foundation",
      currency: "USD",
      amount: 25,
      amount_usd: 25,
      interval: "month",
      interval_count: 1,
      status: "active",
      next_billing: "2026-12-30T12:00:00.000Z",
      updated_at: "2026-11-30T12:00:00.000Z",
    },
  ],
};

const render_page = () => {
  const Stub = createRoutesStub([
    {
      path: "/dashboard/subscriptions",
      Component: Subscriptions as any,
      loader: () => data,
    },
  ]);
  return render(<Stub initialEntries={["/dashboard/subscriptions"]} />);
};

describe("recurring donations table", () => {
  afterEach(reset_viewport);

  test.each([375, 1440])(
    "at %i it keeps all five columns, with Cancel under Actions",
    async (width) => {
      await page.viewport(width, 800);
      const screen = await render_page();
      for (const name of [
        "Recipient",
        "Amount",
        "Status",
        "Next payment",
        "Actions",
      ]) {
        await expect
          .element(screen.getByRole("columnheader", { name, exact: true }))
          .toBeVisible();
      }
      const recipient = screen.getByRole("columnheader", { name: "Recipient" });
      expect(recipient.element().clientWidth).toBeGreaterThanOrEqual(160);
      const cancel = screen.getByRole("link", {
        name: "Cancel Casa Esperanza Foundation",
      });
      await expect.element(cancel).toBeVisible();
      expect(cancel.elements()).toHaveLength(1);
      const cell = cancel.element().closest("td")!;
      expect(cell.cellIndex).toBe(4);

      const wrap = screen.container.querySelector(".table-scroll")!;
      expect(wrap.scrollWidth > wrap.clientWidth).toBe(width === 375);
      const root = document.documentElement;
      expect(root.scrollWidth).toBe(root.clientWidth);
    }
  );
});
