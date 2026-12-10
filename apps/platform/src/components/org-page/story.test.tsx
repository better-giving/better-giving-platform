import { afterEach, describe, expect, test } from "vitest";
import { page } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import { in_view, prose, story } from "#/__tests__/fixtures/org-layout";
import { reset_viewport } from "#/__tests__/fixtures/viewport";
import { Story } from "./story";

afterEach(async () => {
  await cleanup();
  window.scrollTo(0, 0);
  await reset_viewport();
});

const FIELD = "flex flex-col gap-5 leading-relaxed md:text-lg";

/** a paragraph whose words include one link */
const linked = (key: string, label: string, href: string) => ({
  _type: "block",
  _key: key,
  style: "normal",
  markDefs: [{ _type: "link", _key: `${key}-m`, href }],
  children: [
    { _type: "span", _key: `${key}-a`, text: "See ", marks: [] },
    { _type: "span", _key: `${key}-b`, text: label, marks: [`${key}-m`] },
    { _type: "span", _key: `${key}-c`, text: " for more.", marks: [] },
  ],
});

const paras = (...p: string[]): object[] => JSON.parse(story(...p));

/** a link in the first lines, then three screens of prose, then a link at the
 * very end */
const LONG_WITH_LINKS = JSON.stringify([
  linked("near", "first link", "https://example.org/near"),
  ...paras(prose(1500), prose(1500), prose(1500)),
  linked("far", "last link", "https://example.org/far"),
]);

/** the story in a column, with room under it to keep the page tall */
function mount(json: string) {
  return render(
    <div>
      <div className="max-w-180">
        <Story json={json} cut="box" field={FIELD} />
      </div>
      <div style={{ height: 4000 }} />
    </div>
  );
}

/** within the viewport, to a pixel */
function in_reach(el: Element): boolean {
  const r = el.getBoundingClientRect();
  return r.top > -1 && r.bottom <= window.innerHeight + 1;
}

const anchor = (root: Element, href: string) =>
  root.querySelector(`a[href="${href}"]`) as HTMLAnchorElement;

describe("Story", () => {
  test("a link under the fade can't take focus until the story opens; one in the lines shown always can", async () => {
    await page.viewport(1440, 800);
    const screen = await mount(LONG_WITH_LINKS);
    const near = anchor(screen.container, "https://example.org/near");
    const far = anchor(screen.container, "https://example.org/far");
    const more = screen.getByRole("button", { name: "Read the full story" });
    await expect.element(more).toBeVisible();

    await expect.poll(() => far.inert).toBe(true);
    expect(near.inert).toBe(false);
    near.focus();
    expect(document.activeElement).toBe(near);
    far.focus();
    expect(document.activeElement).not.toBe(far);

    await more.click();
    await expect.poll(() => far.inert).toBe(false);
    far.focus();
    expect(document.activeElement).toBe(far);

    await screen.getByRole("button", { name: "Show less" }).click();
    await expect.poll(() => far.inert).toBe(true);
    expect(near.inert).toBe(false);
  });

  test('"Show less" brings the button back into view when closing snaps the story up past it', async () => {
    await page.viewport(1440, 800);
    const screen = await mount(LONG_WITH_LINKS);
    const box = document.getElementById(
      screen
        .getByRole("button", { name: "Read the full story" })
        .element()
        .getAttribute("aria-controls") as string
    ) as HTMLElement;
    const cut = box.getBoundingClientRect().height;
    await screen.getByRole("button", { name: "Read the full story" }).click();
    const less = screen.getByRole("button", { name: "Show less" });
    // the opened story is far taller than its cut, so the button sits well down the page
    await expect
      .poll(() => box.getBoundingClientRect().height)
      .toBeGreaterThan(cut * 3);
    (less.element() as HTMLElement).scrollIntoView({ block: "center" });
    await expect.poll(() => in_view(less.element())).toBe(true);
    const scrolled = window.scrollY;
    expect(scrolled).toBeGreaterThan(cut);

    await less.click();
    const more = screen.getByRole("button", { name: "Read the full story" });
    await expect.element(more).toHaveAttribute("aria-expanded", "false");
    expect(window.scrollY).toBeLessThan(scrolled);
    // scrolled to the top edge, give or take a subpixel
    await expect.poll(() => in_reach(more.element())).toBe(true);
  });
});
