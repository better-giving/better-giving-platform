import { createRoutesStub } from "react-router";
import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import type { IBappRow } from "./table";
import { Table } from "./table";

const row = (
  id: string,
  updated_at: string,
  status: IBappRow["status"],
  bank_summary: string
): IBappRow => ({
  id,
  npo_id: 1,
  bank_summary,
  bank_statement_url: "",
  date_created: updated_at,
  updated_at,
  status,
  rejection_reason: "",
});

const ITEMS = [
  row("a", "2026-01-01T00:00:00Z", "under-review", "Bank A"),
  row("b", "2026-03-01T00:00:00Z", "approved", "Bank B"),
  row("c", "2026-02-01T00:00:00Z", "rejected", "Bank C"),
];

async function render_table() {
  const Stub = createRoutesStub([
    { path: "/", Component: () => <Table items={ITEMS} /> },
  ]);
  return await render(<Stub initialEntries={["/"]} />);
}

const accounts = (container: Element) =>
  [...container.querySelectorAll("tbody tr td:nth-child(3)")].map(
    (td) => td.textContent
  );

const sorted_headers = (container: Element) =>
  [...container.querySelectorAll("th[aria-sort]")].map((th) => [
    th.querySelector("button")?.textContent,
    th.getAttribute("aria-sort"),
  ]);

describe("banking applications — sort", () => {
  it("starts sorted by Last updated, newest first", async () => {
    const screen = await render_table();
    await expect
      .element(
        screen.getByRole("columnheader", { name: "Last updated", exact: true })
      )
      .toHaveAttribute("aria-sort", "descending");
    expect(accounts(screen.container)).toEqual(["Bank B", "Bank C", "Bank A"]);
    expect(sorted_headers(screen.container)).toEqual([
      ["Last updated", "descending"],
    ]);
  });

  it("a press alternates the direction and never clears the sort", async () => {
    const screen = await render_table();
    const header = screen.getByRole("button", {
      name: "Last updated",
      exact: true,
    });
    const th = screen.getByRole("columnheader", {
      name: "Last updated",
      exact: true,
    });
    const status = screen.getByRole("status").first();

    await header.click();
    await expect.element(th).toHaveAttribute("aria-sort", "ascending");
    expect(accounts(screen.container)).toEqual(["Bank A", "Bank C", "Bank B"]);

    await header.click();
    await expect.element(th).toHaveAttribute("aria-sort", "descending");
    expect(accounts(screen.container)).toEqual(["Bank B", "Bank C", "Bank A"]);

    await header.click();
    await expect.element(th).toHaveAttribute("aria-sort", "ascending");
    expect(screen.container.textContent).not.toContain("Sort cleared");
    await expect
      .element(status)
      .toHaveTextContent("Sorted by Last updated, ascending");
  });

  it("another column takes the sort alone, Z–A first", async () => {
    const screen = await render_table();
    await screen.getByRole("button", { name: "Status", exact: true }).click();
    await expect
      .element(
        screen.getByRole("columnheader", { name: "Status", exact: true })
      )
      .toHaveAttribute("aria-sort", "descending");
    // status descending: under-review, rejected, approved
    expect(accounts(screen.container)).toEqual(["Bank A", "Bank C", "Bank B"]);
    expect(sorted_headers(screen.container)).toEqual([
      ["Status", "descending"],
    ]);

    await screen.getByRole("button", { name: "Status", exact: true }).click();
    await expect
      .element(
        screen.getByRole("columnheader", { name: "Status", exact: true })
      )
      .toHaveAttribute("aria-sort", "ascending");
    expect(accounts(screen.container)).toEqual(["Bank B", "Bank C", "Bank A"]);
    expect(sorted_headers(screen.container)).toEqual([["Status", "ascending"]]);
  });

  it("Endowment and Account have no sort button", async () => {
    const screen = await render_table();
    await expect
      .element(screen.getByRole("columnheader", { name: "Endowment" }))
      .toBeVisible();
    expect(
      screen.getByRole("button", { name: "Endowment" }).query()
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Account" }).query()).toBeNull();
  });
});
