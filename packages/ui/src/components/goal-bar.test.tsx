import { describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { GoalBar } from "./goal-bar";

function fill_of(el: HTMLElement) {
  const fill = el.querySelector<HTMLElement>(
    "[data-slot='progress-indicator']"
  );
  if (!fill) throw new Error("no fill");
  return fill;
}

describe("GoalBar", () => {
  test("a gift far short of the goal still shows a visible fill", async () => {
    const screen = await render(
      <div style={{ width: 300 }}>
        <GoalBar raised={5} goal={100_000} />
      </div>
    );
    const fill = fill_of(screen.container);
    expect(fill.getBoundingClientRect().width).toBeGreaterThanOrEqual(4);
  });

  test("is a named progress bar that reads its share of the goal", async () => {
    const screen = await render(<GoalBar raised={250} goal={1000} />);
    const bar = screen.getByRole("progressbar", { name: "Amount raised" });
    await expect.element(bar).toHaveAttribute("aria-valuenow", "250");
    await expect.element(bar).toHaveAttribute("aria-valuemax", "1000");
  });

  test("nothing raised shows no fill", async () => {
    const screen = await render(
      <div style={{ width: 300 }}>
        <GoalBar raised={0} goal={1000} />
      </div>
    );
    expect(fill_of(screen.container).getBoundingClientRect().width).toBe(0);
  });

  test("a goal of 0 renders a real width, not NaN", async () => {
    const screen = await render(
      <div style={{ width: 300 }}>
        <GoalBar raised={0} goal={0} />
        <GoalBar raised={250} goal={0} />
      </div>
    );
    const [empty, met] = [
      ...screen.container.querySelectorAll<HTMLElement>(
        "[data-slot='progress-indicator']"
      ),
    ];
    expect(empty.style.width).not.toContain("NaN");
    expect(met.style.width).not.toContain("NaN");
    expect(empty.getBoundingClientRect().width).toBe(0);
    // anything raised has met a goal of 0
    expect(met.getBoundingClientRect().width).toBe(300);
  });
});
