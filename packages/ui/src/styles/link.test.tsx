import { afterEach, describe, expect, test } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";

afterEach(async () => {
  await cleanup();
});

/** resolves a CSS color token to the computed rgb() string Chromium reports */
function computed_color(var_name: string) {
  const probe = document.createElement("span");
  probe.style.color = `var(${var_name})`;
  document.body.append(probe);
  const value = getComputedStyle(probe).color;
  probe.remove();
  return value;
}

describe("the link utility", () => {
  test("rests without an underline in --link, underlines in --link-hover on hover, and underlines with a focus ring on keyboard focus only", async () => {
    const rest_ink = computed_color("--link");
    const hover_ink = computed_color("--link-hover");
    expect(rest_ink).not.toBe(hover_ink);

    const screen = await render(
      <div>
        <button type="button">Before</button>
        <a href="#target" className="link" onClick={(e) => e.preventDefault()}>
          Details
        </a>
      </div>
    );
    const link = screen.getByRole("link", { name: "Details" });
    const el = link.element();

    // at rest: brand link ink, no underline, no outline
    expect(getComputedStyle(el).color).toBe(rest_ink);
    expect(getComputedStyle(el).textDecorationLine).toBe("none");
    expect(getComputedStyle(el).outlineStyle).toBe("none");

    // hover on fine pointer: deeper ink + underline 2px off
    await link.hover();
    expect(getComputedStyle(el).color).toBe(hover_ink);
    expect(getComputedStyle(el).textDecorationLine).toBe("underline");
    expect(getComputedStyle(el).textUnderlineOffset).toBe("2px");

    await link.unhover();
    expect(getComputedStyle(el).textDecorationLine).toBe("none");

    // pointer click: no :focus-visible ring
    await link.click();
    expect(getComputedStyle(el).outlineStyle).toBe("none");

    // keyboard focus: underline + 2px focus ring
    (
      screen.getByRole("button", { name: "Before" }).element() as HTMLElement
    ).focus();
    await userEvent.tab();
    await expect.element(link).toHaveFocus();
    expect(getComputedStyle(el).textDecorationLine).toBe("underline");
    expect(getComputedStyle(el).outlineStyle).toBe("solid");
    expect(getComputedStyle(el).outlineWidth).toBe("2px");
    expect(getComputedStyle(el).outlineOffset).toBe("2px");
  });
});
