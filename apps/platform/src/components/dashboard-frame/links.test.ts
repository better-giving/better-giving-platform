import { ListCheck, Wallet } from "lucide-react";
import { describe, expect, test } from "vitest";
import { find_active_link, type LinkGroup } from "./links";

const ROOT = "/admin/:id/";

const groups: LinkGroup[] = [
  {
    links: [
      { title: "Dashboard", to: "dashboard", end: true, icon: { fn: Wallet } },
      {
        title: "Programs",
        to: "programs",
        nests: ["program-editor"],
        icon: { fn: ListCheck },
      },
      { title: "Savings log", to: "savings/log", icon: { fn: Wallet } },
      { title: "Savings", to: "savings", icon: { fn: Wallet } },
    ],
  },
];

const at = (path: string, honour_end = true) =>
  find_active_link(groups, ROOT, path, { honour_end });

describe("find_active_link", () => {
  test("a link's own page is the link, and own", () => {
    expect(at("/admin/1/programs")).toMatchObject({
      link: { title: "Programs" },
      own: true,
    });
  });

  test("a page under a link belongs to it, and is not own", () => {
    expect(at("/admin/1/programs/abc")).toMatchObject({
      link: { title: "Programs" },
      own: false,
    });
  });

  test("a `nests` page belongs to the link that declares it", () => {
    expect(at("/admin/1/program-editor/abc")).toMatchObject({
      link: { title: "Programs" },
      own: false,
    });
  });

  test("the longest prefix wins", () => {
    expect(at("/admin/1/savings/log/2026")?.link.title).toBe("Savings log");
    expect(at("/admin/1/savings")?.link.title).toBe("Savings");
  });

  test("a prefix is by whole segment, never by characters", () => {
    expect(at("/admin/1/savingsplan")).toBeUndefined();
  });

  test("an `end` link matches its own page only when honouring end", () => {
    expect(at("/admin/1/dashboard/extra")).toBeUndefined();
    expect(at("/admin/1/dashboard/extra", false)?.link.title).toBe("Dashboard");
  });

  test("a path no link owns is none", () => {
    expect(at("/admin/1/elsewhere")).toBeUndefined();
  });
});
