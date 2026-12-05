import { type ComponentProps, useState } from "react";
import { describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { Slider } from "./slider";

type OneProps = Extract<ComponentProps<typeof Slider>, { value: number }>;
type TwoProps = Extract<
  ComponentProps<typeof Slider>,
  { value: readonly [number, number] }
>;

/** holds the value the way a real caller does, so each key starts from the
 *  last one's result. */
function One({
  initial,
  seen,
  ...props
}: Omit<OneProps, "value" | "on_change"> & {
  initial: number;
  seen?: number[];
}) {
  const [v, set_v] = useState(initial);
  return (
    <Slider
      {...props}
      value={v}
      on_change={(n) => {
        seen?.push(n);
        set_v(n);
      }}
    />
  );
}

function Two({
  initial,
  ...props
}: Omit<TwoProps, "value" | "on_change"> & {
  initial: [number, number];
}) {
  const [v, set_v] = useState(initial);
  return <Slider {...props} value={v} on_change={set_v} />;
}

const focus = (el: Element) => (el as HTMLElement).focus();

describe("Slider", () => {
  test("takes its accessible name from label, drawn or hidden", async () => {
    const screen = await render(
      <>
        <Slider
          label="Years"
          value={5}
          min={5}
          max={20}
          step={5}
          on_change={() => {}}
        />
        <Slider
          label="Processing fee"
          hide_label
          value={0.02}
          min={0}
          max={0.1}
          step={0.001}
          on_change={() => {}}
        />
      </>
    );
    await expect
      .element(screen.getByRole("slider", { name: "Years" }))
      .toBeInTheDocument();
    await expect
      .element(screen.getByRole("slider", { name: "Processing fee" }))
      .toBeInTheDocument();
  });

  test("arrow keys step from the value the parent last set", async () => {
    const seen: number[] = [];
    const screen = await render(
      <One label="Years" initial={10} min={5} max={20} step={5} seen={seen} />
    );
    const thumb = screen.getByRole("slider", { name: "Years" });
    focus(thumb.element());

    await userEvent.keyboard("{ArrowRight}");
    await expect.element(thumb).toHaveAttribute("aria-valuenow", "15");
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(thumb).toHaveAttribute("aria-valuenow", "20");
    await userEvent.keyboard("{ArrowLeft}");
    await expect.element(thumb).toHaveAttribute("aria-valuenow", "15");
    expect(seen).toEqual([15, 20, 15]);
  });

  test("format is what each thumb reads out as, and readings override it", async () => {
    const screen = await render(
      <>
        <One
          label="Processing fee"
          initial={0.035}
          min={0}
          max={0.1}
          step={0.005}
          format={(v) => `${(v * 100).toFixed(1)}%`}
        />
        <Slider
          label="Gift size"
          stops={["$1", "$5", "$25", "$100"]}
          value={2}
          on_change={() => {}}
          readings={["$30"]}
        />
        <Slider
          label="Bound"
          stops={["$1", "$5", "$25", "$100"]}
          value={1}
          on_change={() => {}}
        />
      </>
    );
    const fee = screen.getByRole("slider", { name: "Processing fee" });
    await expect.element(fee).toHaveAttribute("aria-valuetext", "3.5%");
    focus(fee.element());
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(fee).toHaveAttribute("aria-valuetext", "4.0%");

    await expect
      .element(screen.getByRole("slider", { name: "Gift size" }))
      .toHaveAttribute("aria-valuetext", "$30");
    await expect
      .element(screen.getByRole("slider", { name: "Bound" }))
      .toHaveAttribute("aria-valuetext", "$5");
  });

  test("a pair: a group named by the label, each thumb by its label, and they meet but never cross", async () => {
    const screen = await render(
      <Two
        label="Gift range"
        thumb_labels={["Smallest gift", "Largest gift"]}
        initial={[40, 50]}
        min={0}
        max={100}
        step={10}
      />
    );
    await expect
      .element(screen.getByRole("group", { name: "Gift range" }))
      .toBeInTheDocument();
    const lower = screen.getByRole("slider", { name: "Smallest gift" });
    const upper = screen.getByRole("slider", { name: "Largest gift" });

    focus(lower.element());
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(lower).toHaveAttribute("aria-valuenow", "50");
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(lower).toHaveAttribute("aria-valuenow", "50");
    await expect.element(upper).toHaveAttribute("aria-valuenow", "50");

    focus(upper.element());
    await userEvent.keyboard("{ArrowLeft}");
    await expect.element(upper).toHaveAttribute("aria-valuenow", "50");
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(upper).toHaveAttribute("aria-valuenow", "60");
  });

  test("submits with its form only when named: one name, a shared name, or a pair", async () => {
    const screen = await render(
      <form data-testid="form">
        <Slider label="Unnamed" value={3} on_change={() => {}} />
        <Slider label="Years" name="years" value={5} on_change={() => {}} />
        <Slider
          label="Range"
          name="bounds"
          thumb_labels={["Low", "High"]}
          value={[10, 30]}
          on_change={() => {}}
        />
        <Slider
          label="Split"
          name={["from", "to"]}
          thumb_labels={["From", "To"]}
          value={[1, 2]}
          on_change={() => {}}
        />
      </form>
    );
    const form = screen.getByTestId("form").element() as HTMLFormElement;
    const data = new FormData(form);
    expect([...data.keys()].sort()).toEqual(
      ["bounds", "bounds", "from", "to", "years"].sort()
    );
    expect(data.get("years")).toBe("5");
    expect(data.getAll("bounds")).toEqual(["10", "30"]);
    expect(data.get("from")).toBe("1");
    expect(data.get("to")).toBe("2");
  });

  describe("pointer", () => {
    const row_of = (container: Element) =>
      container.querySelector('[data-part="control"]') as HTMLElement;
    const now = (thumb: { element: () => Element }) =>
      Number(thumb.element().getAttribute("aria-valuenow"));

    test("a press on the track moves the nearest thumb to it, and only that one", async () => {
      const screen = await render(
        <Two
          label="Gift range"
          thumb_labels={["Smallest gift", "Largest gift"]}
          initial={[10, 90]}
          min={0}
          max={100}
          step={1}
        />
      );
      const lower = screen.getByRole("slider", { name: "Smallest gift" });
      const upper = screen.getByRole("slider", { name: "Largest gift" });
      const row = row_of(screen.container);
      const { width, height } = row.getBoundingClientRect();

      await page
        .elementLocator(row)
        .click({ position: { x: width * 0.7, y: height / 2 } });
      await expect.poll(() => now(upper)).toBeGreaterThan(55);
      expect(now(upper)).toBeLessThan(85);
      expect(now(lower)).toBe(10);

      await page
        .elementLocator(row)
        .click({ position: { x: width * 0.2, y: height / 2 } });
      await expect.poll(() => now(lower)).toBeGreaterThan(10);
      expect(now(lower)).toBeLessThan(35);
      expect(now(upper)).toBeGreaterThan(55);
    });

    test("a press on a thumb's hit area outside its disc goes to the row and moves the thumb", async () => {
      const screen = await render(
        <One label="Years" initial={50} min={0} max={100} step={1} />
      );
      const thumb = screen.getByRole("slider", { name: "Years" });
      // the hidden input sits inside the thumb part
      const part = thumb.element().closest('[data-part="thumb"]') as Element;
      const row = row_of(screen.container);
      const t = part.getBoundingClientRect();
      const r = row.getBoundingClientRect();
      // the disc is 20px; 11px sideways is on the thumb's hit area, outside it
      await page.elementLocator(row).click({
        position: {
          x: t.left + t.width / 2 - r.left + 11,
          y: t.top + t.height / 2 - r.top,
        },
      });
      await expect.poll(() => now(thumb)).toBeGreaterThan(50);
    });
  });

  test("disabled: submits nothing, takes no tab stop, and keys do nothing", async () => {
    const seen: number[] = [];
    const screen = await render(
      <form data-testid="form">
        <button type="button">Before</button>
        <One
          label="Years"
          name="years"
          initial={10}
          min={5}
          max={20}
          step={5}
          disabled
          seen={seen}
        />
        <button type="button">After</button>
      </form>
    );
    const form = screen.getByTestId("form").element() as HTMLFormElement;
    expect(new FormData(form).has("years")).toBe(false);

    focus(screen.getByRole("button", { name: "Before" }).element());
    await userEvent.tab();
    await expect
      .element(screen.getByRole("button", { name: "After" }))
      .toHaveFocus();

    const thumb = screen.getByRole("slider", { name: "Years" });
    focus(thumb.element());
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(thumb).toHaveAttribute("aria-valuenow", "10");
    expect(seen).toEqual([]);
  });
});
