import { expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import { Marquee } from "./marquee";

const setup = (axis: "x" | "y") =>
  render(
    <Marquee
      axis={axis}
      speed={30}
      classes={{ root: "w-150 h-50", copy: "gap-4 px-2" }}
    >
      <button type="button" className="size-10">
        Logo
      </button>
    </Marquee>
  );

const parts = () => {
  const root = document.querySelector<HTMLElement>(".marquee");
  if (!root) throw new Error("no marquee");
  return { root, copies: [...root.children] as HTMLElement[] };
};

test.each([
  ["x", "offsetWidth", "clientWidth"],
  ["y", "offsetHeight", "clientHeight"],
] as const)(
  "%s: each copy is as long as the window, and a lap takes its length at the given speed",
  async (axis, length, window_length) => {
    await setup(axis);
    const { root, copies } = parts();
    expect(copies).toHaveLength(2);
    for (const copy of copies)
      expect(copy[length]).toBeGreaterThanOrEqual(root[window_length]);
    await expect
      .poll(() => copies[0].getAnimations()[0]?.effect?.getTiming().duration)
      .toBeCloseTo((copies[0][length] / 30) * 1000, 0);
  }
);

test("the pointer holds it still, and the second copy is not read out", async () => {
  await setup("x");
  const { copies } = parts();
  const states = () => copies.map((c) => c.getAnimations()[0]?.playState);
  expect(states()).toEqual(["running", "running"]);
  await page
    .elementLocator(parts().root)
    .hover({ position: { x: 300, y: 100 } });
  await expect.poll(states).toEqual(["paused", "paused"]);
  expect(page.getByRole("button", { name: "Logo" }).elements()).toHaveLength(1);
});
