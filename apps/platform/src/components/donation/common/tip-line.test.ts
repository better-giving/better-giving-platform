import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

const ctx = vi.hoisted(() => ({
  fiscal_sponsored: undefined as boolean | undefined,
}));
vi.mock("../context", () => ({
  use_donation: () => ({
    don: {
      base_url: "https://test.example.com",
      recipient: { fiscal_sponsored: ctx.fiscal_sponsored },
    },
  }),
}));

const { NoTipLine } = await import("./tip-field");
const text = () => renderToStaticMarkup(createElement(NoTipLine));

describe("the nothing-picked tip line", () => {
  test("a plain nonprofit sees the no-platform-fees sentence first", () => {
    ctx.fiscal_sponsored = false;
    const html = text();
    expect(html).toContain("charges no platform fees.");
    expect(html).toContain("A small optional contribution");
  });

  test("a fiscally sponsored nonprofit's line starts at the optional contribution", () => {
    ctx.fiscal_sponsored = true;
    const html = text();
    expect(html).not.toContain("no platform fees");
    expect(html).toMatch(
      /<p[^>]*>A small optional contribution, separate from any payment processing fee, helps keep this free for every nonprofit\.<\/p>/
    );
  });
});
