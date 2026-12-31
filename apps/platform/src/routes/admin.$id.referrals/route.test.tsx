import { createRoutesStub } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

const npo_get = vi.hoisted(() => vi.fn());
vi.mock("$/pg/queries/npo", async (orig) => ({
  ...(await orig<object>()),
  npo_get,
}));
const referred_by = vi.hoisted(() => vi.fn());
const referrer_donations = vi.hoisted(() => vi.fn());
const pending_earnings = vi.hoisted(() => vi.fn());
const payout_ltd_get = vi.hoisted(() => vi.fn());
const npo_bapps = vi.hoisted(() => vi.fn());
const npo_default_bapp = vi.hoisted(() => vi.fn());
vi.mock("$/referrals", () => ({ referred_by }));
vi.mock("$/pg/queries/dist", async (orig) => ({
  ...(await orig<object>()),
  referrer_donations,
}));
vi.mock("$/pg/queries/referrer", async (orig) => ({
  ...(await orig<object>()),
  pending_earnings,
  payout_ltd_get,
}));
vi.mock("$/pg/queries/banking", async (orig) => ({
  ...(await orig<object>()),
  npo_default_bapp,
  npo_bapps,
}));
vi.mock("$/pg/db", () => ({ db: {} }));
vi.mock("#/.server/auth", async () =>
  (await import("$/auth/test-utils")).make_auth_mock()
);
vi.mock("remix-client-cache", () => ({
  CacheRoute: (Component: any) => Component,
  createClientLoaderCache: () => undefined,
}));

import { admin_ctx } from "$/auth/test-utils";
import { loader } from "./api";
import Page from "./route";

const NPO_ID = 7;

const render_referrals = () => {
  const Stub = createRoutesStub([
    {
      path: "/admin/:id",
      children: [
        {
          path: "referrals",
          Component: Page as any,
          loader: loader as any,
          middleware: [
            async ({ context }, next) => {
              context.set(admin_ctx, NPO_ID);
              return next();
            },
          ],
        },
      ],
    },
  ]);
  return render(<Stub initialEntries={[`/admin/${NPO_ID}/referrals`]} />);
};

describe("nonprofit referrals", () => {
  it("tells the admin the link isn't set up instead of failing the page", async () => {
    npo_get.mockResolvedValue({ id: NPO_ID, referral_id: null });

    const screen = await render_referrals();

    await expect
      .element(
        screen.getByText(
          "Your referral link isn't set up yet. Check back soon or contact support."
        )
      )
      .toBeVisible();
    expect(screen.getByText("Earnings", { exact: true }).query()).toBeNull();
  });

  it.each([
    ["no bank on file", [], "/admin/7/banking/new"],
    ["a bank under review", [{ status: "under-review" }], "/admin/7/banking"],
  ] as const)(
    "links to commission setup for a manual wire nonprofit: %s",
    async (_, items, target) => {
      npo_bapps.mockResolvedValue({ items });
      npo_get.mockResolvedValue({
        id: NPO_ID,
        referral_id: "NPO-REF-77",
        payout_method: "manual_wire",
      });
      referred_by.mockResolvedValue([]);
      referrer_donations.mockResolvedValue({ items: [] });
      pending_earnings.mockResolvedValue(80);
      payout_ltd_get.mockResolvedValue(0);
      npo_default_bapp.mockResolvedValue(undefined);
      const screen = await render_referrals();
      await expect
        .element(screen.getByRole("link", { name: "Setup" }))
        .toHaveAttribute("href", target);
    }
  );

  it("a manual wire nonprofit with a default bank links that bank to Banking, not a new-bank form", async () => {
    npo_bapps.mockResolvedValue({ items: [{ status: "default" }] });
    npo_get.mockResolvedValue({
      id: NPO_ID,
      referral_id: "NPO-REF-77",
      payout_method: "manual_wire",
    });
    referred_by.mockResolvedValue([]);
    referrer_donations.mockResolvedValue({ items: [] });
    pending_earnings.mockResolvedValue(80);
    payout_ltd_get.mockResolvedValue(0);
    npo_default_bapp.mockResolvedValue({
      status: "default",
      bank_summary: "USD account ending in 1234",
    });

    const screen = await render_referrals();

    await expect
      .element(screen.getByRole("link", { name: "USD account ending in 1234" }))
      .toHaveAttribute("href", "/admin/7/banking");
    expect(screen.getByRole("link", { name: "Setup" }).query()).toBeNull();
  });

  it("shows the issued referral ID, its link and the earnings once the nonprofit has one", async () => {
    npo_get.mockResolvedValue({ id: NPO_ID, referral_id: "NPO-REF-77" });
    referred_by.mockResolvedValue([
      {
        id: 12,
        name: "Harbor Clinic",
        up_until: "2099-01-01",
        ltd: 0,
      },
    ]);
    referrer_donations.mockResolvedValue({ items: [] });
    pending_earnings.mockResolvedValue(0);
    payout_ltd_get.mockResolvedValue(0);
    npo_default_bapp.mockResolvedValue(undefined);

    const screen = await render_referrals();

    await expect
      .element(screen.getByText("NPO-REF-77", { exact: true }))
      .toBeVisible();
    await expect
      .element(screen.getByText("/register?referrer=NPO-REF-77"))
      .toBeVisible();
    await expect
      .element(screen.getByRole("heading", { name: "Earnings", exact: true }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "Harbor Clinic" }))
      .toBeVisible();
    expect(screen.getByText("isn't set up yet").query()).toBeNull();
  });
});
