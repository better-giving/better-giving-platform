import { describe, expect, test } from "vitest";
import { SITE_PAGES } from "@/site-pages";
import { is_site_page } from "$/site-auth/paths";
import { linkGroups, site_link_groups } from "./constants";

const titles = (groups: typeof linkGroups) =>
  groups.flatMap((g) => g.links.map((l) => l.title));

describe("a hosted nonprofit's menu", () => {
  test("shows only the pages the layout lets through", () => {
    expect(titles(site_link_groups)).toEqual([
      "Dashboard",
      "Savings",
      "Investments",
      "Banking",
      "Referrals",
    ]);
  });

  test("every row of it is an allow-listed page, and every other row is not", () => {
    const shown = new Set(site_link_groups.flatMap((g) => g.links));
    for (const link of linkGroups.flatMap((g) => g.links)) {
      expect(is_site_page(7, `/admin/7/${link.to}`)).toBe(shown.has(link));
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
