import { createRoutesStub } from "react-router";
import { afterEach, describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { page as browser } from "vitest/browser";
import { reset_viewport } from "#/__tests__/fixtures/viewport";
import {
  compare_chips,
  compare_page,
  compare_pages,
} from "#/content/compare/data";
import SecurityPolicy from "../_app.security-policy/route";
import Page, { meta } from "./route";

const GB = compare_page("givebutter")!;

function render_slug(slug = "givebutter", override?: Partial<typeof GB>) {
  const page = { ...compare_page(slug)!, ...override };
  const Stub = createRoutesStub([
    {
      path: "/compare/:slug",
      loader: () => ({ page, chips: compare_chips() }),
      Component: Page as never,
      HydrateFallback: () => null,
    },
    { path: "/register", Component: () => null },
    { path: "/pricing", Component: () => null },
    { path: "/security-policy", Component: SecurityPolicy },
  ]);
  return render(<Stub initialEntries={[`/compare/${slug}`]} />);
}

describe("compare page", () => {
  afterEach(reset_viewport);

  test("the feature table shows every core row, then the More on divider, then the rest", async () => {
    const screen = await render_slug();
    await expect
      .element(screen.getByRole("heading", { level: 1 }))
      .toHaveTextContent(GB.h1);

    const rows = [...screen.container.querySelectorAll("table tbody tr")];
    const core = GB.rows.filter((r) => r.core);
    const more = GB.rows.filter((r) => !r.core);
    expect(rows).toHaveLength(core.length + 1 + more.length);
    expect(
      rows.slice(0, core.length).map((r) => r.querySelector("th")?.textContent)
    ).toEqual(core.map((r) => r.feature));
    expect(rows[core.length]?.textContent).toBe("More on Givebutter");
    expect(
      rows.slice(core.length + 1).map((r) => r.querySelector("th")?.textContent)
    ).toEqual(more.map((r) => r.feature));
  });

  test("a value carries its numbered source links, and the list they target is collapsed", async () => {
    const screen = await render_slug();
    const first = screen.container.querySelector("table tbody tr")!;
    const links = [...first.querySelectorAll("sup a")].map((a) =>
      a.getAttribute("href")
    );
    expect(links).toEqual(["#s1", "#s2", "#s3"]);

    const details = screen.container.querySelector("details")!;
    expect(details.open).toBe(false);
    expect(details.querySelectorAll("li[id^='s']")).toHaveLength(
      GB.sources.length
    );
  });

  test("exactly one chip is current, and it is this page's", async () => {
    const screen = await render_slug();
    const current = screen.container.querySelectorAll(
      "nav[aria-labelledby='all-comparisons'] [aria-current='page']"
    );
    expect(current).toHaveLength(1);
    expect(current[0]?.textContent).toBe("Givebutter");
    expect(
      screen.container.querySelectorAll(
        "nav[aria-labelledby='all-comparisons'] a"
      )
    ).toHaveLength(compare_pages.length);
  });

  test("the visible FAQ questions are the json-ld questions", async () => {
    const screen = await render_slug();
    const visible = [
      ...screen.container.querySelectorAll("section h3 button"),
    ].map((b) => b.textContent);
    expect(visible).toEqual(GB.faq.map((f) => f.q));

    const ld = (
      meta({ loaderData: { page: GB, chips: compare_chips() } } as never) as {
        "script:ld+json"?: { mainEntity: { name: string }[] };
      }[]
    ).find((d) => d["script:ld+json"])?.["script:ld+json"];
    expect(ld?.mainEntity.map((m) => m.name)).toEqual(visible);
  });

  test("the first answer is open on a desktop viewport", async () => {
    await browser.viewport(1280, 800);
    const screen = await render_slug();
    await expect
      .element(screen.getByRole("button", { name: GB.faq[0].q }))
      .toHaveAttribute("aria-expanded", "true");
    await expect
      .element(screen.getByRole("button", { name: GB.faq[1].q }))
      .toHaveAttribute("aria-expanded", "false");
  });

  test("every row is closed on a phone viewport", async () => {
    await browser.viewport(375, 800);
    const screen = await render_slug();
    await expect
      .element(screen.getByRole("button", { name: GB.faq[0].q }))
      .toHaveAttribute("aria-expanded", "false");
  });

  test("the savings coverage link ends the one section with the FDIC claim and lands on the policy's savings heading", async () => {
    const screen = await render_slug();
    const link = screen.getByRole("link", { name: "How coverage works" });
    await expect
      .element(link)
      .toHaveAttribute("href", "/security-policy#savings");
    const claimed = GB.sections.filter((s) => s.coverage_link);
    expect(claimed).toHaveLength(1);
    expect(link.element().closest("p")?.textContent).toBe(
      `${claimed[0]!.text} How coverage works`
    );

    await link.click();
    await expect
      .element(screen.getByRole("heading", { name: /savings/i }))
      .toHaveAttribute("id", "savings");
  });

  test("the footer note reads the date in words and Tell us mails support", async () => {
    const screen = await render_slug();
    await expect
      .element(screen.getByText(/Last verified November 16, 2026\./))
      .toBeInTheDocument();
    await expect
      .element(screen.getByRole("link", { name: "Tell us" }))
      .toHaveAttribute("href", "mailto:support@better.giving");
  });

  test("the call to action asks once: no Book a demo", async () => {
    const screen = await render_slug();
    expect(screen.container.textContent).not.toContain("Book a demo");
    await expect
      .element(screen.getByRole("heading", { name: GB.h2.cta }))
      .toBeInTheDocument();
  });

  test("the call to action button reads the page's own label", async () => {
    // every page's label equals CtaBand's default, so a distinct one is
    // needed to tell a wired prop from a dropped one
    const screen = await render_slug("givebutter", {
      cta: { label: "Switch from Givebutter", href: GB.cta.href },
    });
    await expect
      .element(screen.getByRole("link", { name: "Switch from Givebutter" }))
      .toHaveAttribute("href", "/register");
  });
});
