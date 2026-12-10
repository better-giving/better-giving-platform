import { describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { Switch } from "./switch";

const box = (el: Element) => el.getBoundingClientRect();

describe("Switch", () => {
  test("the words are its name; the hint describes it after the caller's ids", async () => {
    const screen = await render(
      <>
        <p id="extra">Applies to every campaign.</p>
        <Switch
          name="public_list"
          hint="First names appear under the campaign."
          aria-describedby="extra"
        >
          Show the supporter list
        </Switch>
      </>
    );
    const sw = screen.getByRole("switch");
    await expect.element(sw).toHaveAccessibleName("Show the supporter list");
    await expect
      .element(sw)
      .toHaveAccessibleDescription(
        "Applies to every campaign. First names appear under the campaign."
      );
    const ids = sw.element().getAttribute("aria-describedby")?.split(" ");
    expect(ids?.[0]).toBe("extra");
    expect(ids).toHaveLength(2);
  });

  test("without a hint or caller ids it carries no aria-describedby", async () => {
    const screen = await render(<Switch>Gift alerts</Switch>);
    await expect
      .element(screen.getByRole("switch", { name: "Gift alerts" }))
      .not.toHaveAttribute("aria-describedby");
  });

  test("space toggles it, a press on the hint toggles it, and it posts with its form", async () => {
    const screen = await render(
      <form data-testid="form">
        <Switch name="public_list" hint="First names appear.">
          Show the supporter list
        </Switch>
      </form>
    );
    const sw = screen.getByRole("switch", { name: "Show the supporter list" });
    const form = screen.getByTestId("form").element() as HTMLFormElement;
    await expect.element(sw).not.toBeChecked();
    expect(new FormData(form).has("public_list")).toBe(false);

    await userEvent.tab();
    await expect.element(sw).toHaveFocus();
    await userEvent.keyboard(" ");
    await expect.element(sw).toBeChecked();
    expect(new FormData(form).get("public_list")).toBe("on");

    await screen.getByText("First names appear.").click();
    await expect.element(sw).not.toBeChecked();
  });

  test("disabled: out of the tab order, and a press does not toggle it", async () => {
    const screen = await render(
      <>
        <Switch disabled>Locked</Switch>
        <button type="button">After</button>
      </>
    );
    const sw = screen.getByRole("switch", { name: "Locked" });
    await expect.element(sw).toBeDisabled();
    await userEvent.tab();
    await expect.element(screen.getByRole("button")).toHaveFocus();
    await screen.getByText("Locked").click({ force: true });
    await expect.element(sw).not.toBeChecked();
  });

  test("a switch with words draws the extra-small 26x14 track", async () => {
    const screen = await render(<Switch>Gift alerts</Switch>);
    const el = screen.getByRole("switch", { name: "Gift alerts" }).element();
    expect(getComputedStyle(el).appearance).toBe("none");
    expect(box(el).width).toBeCloseTo(26, 0);
    expect(box(el).height).toBeCloseTo(14, 0);
  });

  test("a bare xs switch is 26x14", async () => {
    const screen = await render(<Switch size="xs" aria-label="Quiet" />);
    const xs = screen.getByRole("switch", { name: "Quiet" }).element();
    expect(box(xs).width).toBeCloseTo(26, 0);
    expect(box(xs).height).toBeCloseTo(14, 0);
  });

  test("an inline layout puts the switch right after the words, not at the row's end", async () => {
    const screen = await render(
      <div style={{ width: 600 }}>
        <Switch layout="inline">Inline words</Switch>
      </div>
    );
    const sw = screen.getByRole("switch", { name: "Inline words" }).element();
    const words = screen.getByText("Inline words").element();
    // the end layout stretches the row, so the switch sits near the 600px edge
    expect(box(sw).left).toBeGreaterThanOrEqual(box(words).left);
    expect(box(sw).right - box(words).left).toBeLessThan(300);
  });

  test("the switch utility draws the track: md 44x24, sm 36x20, filled when on", async () => {
    const screen = await render(
      <>
        <Switch aria-label="Medium" />
        <Switch size="sm" aria-label="Small" />
      </>
    );
    const md = screen.getByRole("switch", { name: "Medium" }).element();
    const sm = screen.getByRole("switch", { name: "Small" }).element();
    // a class nothing draws leaves the UA checkbox: 13px, appearance auto
    expect(getComputedStyle(md).appearance).toBe("none");
    expect(box(md).width).toBeCloseTo(44, 0);
    expect(box(md).height).toBeCloseTo(24, 0);
    expect(box(sm).width).toBeCloseTo(36, 0);
    expect(box(sm).height).toBeCloseTo(20, 0);
    expect(getComputedStyle(md, "::before").content).not.toBe("none");

    const off = getComputedStyle(md).backgroundColor;
    (md as HTMLInputElement).click();
    await expect.poll(() => getComputedStyle(md).backgroundColor).not.toBe(off);
  });
});
