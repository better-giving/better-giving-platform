import { describe, expect, test, vi } from "vitest";

const npo_get = vi.hoisted(() => vi.fn());
const hosted_site_of = vi.hoisted(() => vi.fn(async () => null));
vi.mock("$/hosting/public", () => ({ hosted_site_of }));
vi.mock("$/pg/db", () => ({ db: {} }));
vi.mock("$/pg/queries/npo", () => ({ npo_get }));
vi.mock("#/.server/auth", async () =>
  (await import("$/auth/test-utils")).make_auth_mock({
    user_ctx: true,
    middleware: true,
  })
);

import { admin_ctx, site_ctx, user_ctx } from "#/.server/auth";
import { is_site_page, SITE_PAGES } from "@/site-pages";
import { linkGroups, site_link_groups } from "./constants";
import { loader } from "./route";

const NPO_ID = 11;

const load = (over: { site?: object; role?: string } = {}) =>
  loader({
    request: new Request("https://app.test/admin/11/dashboard"),
    context: {
      get: (k: unknown) =>
        k === admin_ctx
          ? NPO_ID
          : k === user_ctx
            ? { id: "u-1", role: over.role }
            : k === site_ctx
              ? (over.site ?? null)
              : undefined,
    },
  } as any);

describe("npo admin layout loader", () => {
  // a returned Response reaches the route as its data, and `meta` reads
  // `endow.name` off the body text
  test("an npo that doesn't exist throws a 404 to the error boundary", async () => {
    npo_get.mockResolvedValue(undefined);

    await expect(load()).rejects.toMatchObject({ status: 404 });
  });

  test("a person signed in through the site gets the hosted menu and no donor pages", async () => {
    npo_get.mockResolvedValue({
      name: "Lantern",
      logo: "",
      allocation: {},
      payout_minimum: 0,
    });
    const data: any = await load({
      site: { id: "s", email: "a@b.test", npo_id: NPO_ID },
    });
    expect(data.site_menu).toBe(true);
    expect(data.site_session).toBe(true);
  });

  test("a Better Giving account on a hosted nonprofit gets the hosted menu, staff do not", async () => {
    npo_get.mockResolvedValue({
      name: "Lantern",
      logo: "",
      allocation: {},
      payout_minimum: 0,
    });
    hosted_site_of.mockResolvedValue({ label: "lantern" } as never);
    expect(((await load()) as any).site_menu).toBe(true);
    expect(((await load()) as any).site_session).toBe(false);
    expect(((await load({ role: "admin" })) as any).site_menu).toBe(false);
  });

  test("a nonprofit that is not hosted keeps its whole menu", async () => {
    npo_get.mockResolvedValue({
      name: "Plain",
      logo: "",
      allocation: {},
      payout_minimum: 0,
    });
    hosted_site_of.mockResolvedValue(null as never);
    expect(((await load()) as any).site_menu).toBe(false);
  });
});

const titles = (groups: typeof linkGroups) =>
  groups.flatMap((g) => g.links.map((l) => l.title));

describe("a hosted nonprofit's menu", () => {
  test("shows only the pages the layout lets through", () => {
    expect(titles(site_link_groups)).toEqual([
      "Payouts",
      "Savings",
      "Investments",
      "Banking",
      "Referrals",
    ]);
  });

  test("every row of it is an allow-listed page, and every other row is not", () => {
    const shown = new Set(
      site_link_groups.flatMap((g) => g.links.map((l) => l.to))
    );
    for (const link of linkGroups.flatMap((g) => g.links)) {
      expect(is_site_page(7, `/admin/7/${link.to}`)).toBe(shown.has(link.to));
    }
  });

  test("Members, Settings and the rest are not shown", () => {
    for (const gone of [
      "Members",
      "Settings",
      "Campaigns",
      "Donations",
      "Organization",
      "Integrations",
    ]) {
      expect(titles(site_link_groups)).not.toContain(gone);
    }
  });

  test("leaves the full menu's landing titled Dashboard", () => {
    expect(titles(linkGroups)).toContain("Dashboard");
    expect(titles(linkGroups)).not.toContain("Payouts");
  });

  test("draws from the one allow-list", () => {
    expect(SITE_PAGES).toEqual([
      "dashboard",
      "savings",
      "investments",
      "banking",
      "referrals",
    ]);
  });
});
