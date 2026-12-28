import { createRoutesStub } from "react-router";
import { afterEach, expect, onTestFinished, test } from "vitest";
import { render } from "vitest-browser-react";
import { cdp, page, userEvent } from "vitest/browser";
import { reset_viewport } from "#/__tests__/fixtures/viewport";
import { AnnouncementBanner } from "#/components/chrome/announcement-banner";
import { FigureShapes } from "./figure";
import Page from "./route";
import { Screen } from "./screen";

const prefer_motion = (value: "reduce" | "no-preference") =>
  cdp().send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value }],
  });

afterEach(async () => {
  await cdp().send("Emulation.setEmulatedMedia", { features: [] });
  window.scrollTo(0, 0);
});

const setup = async (above: string) => {
  const screen = await render(
    <>
      <div className={above} />
      <FigureShapes />
      <Screen />
      <p>Below it</p>
      <div className="h-[200vh]" />
    </>
  );
  const picture = screen.getByRole("img").element() as HTMLElement;
  const states = () => [
    ...new Set(
      picture.getAnimations({ subtree: true }).map((a) => a.playState)
    ),
  ];
  return {
    picture,
    states,
    below: screen.getByText("Below it"),
    question: screen.getByText("Show me my published campaigns.").element(),
  };
};

test("the opening picture waits to be seen, then plays, and again on hover", async () => {
  await prefer_motion("no-preference");
  const { picture, below, states, question } = await setup("h-[150vh]");
  await expect.poll(states).toEqual(["paused"]);
  expect(getComputedStyle(question).opacity).toBe("0");

  picture.scrollIntoView();
  await expect.poll(states, { timeout: 5_000 }).toEqual(["finished"]);
  expect(getComputedStyle(question).opacity).toBe("1");

  // the scroll may have brought it under the pointer already
  await below.hover();
  await userEvent.hover(picture);
  await expect.poll(states).toContain("running");
});

test.each([
  [393, 659],
  [375, 553],
])(
  "the opening picture plays as the page opens on a %i by %i phone",
  async (width, height) => {
    await page.viewport(width, height);
    onTestFinished(reset_viewport);
    await prefer_motion("no-preference");
    // the announcement and the 4rem header push the picture down
    const Site = createRoutesStub([
      {
        path: "/ai-assistants",
        Component: () => (
          <>
            <AnnouncementBanner />
            <div className="h-16" />
            <Page />
          </>
        ),
      },
    ]);
    const screen = await render(<Site initialEntries={["/ai-assistants"]} />);

    const question = screen
      .getByRole("img", { name: "Show me my published campaigns." })
      .getByText("Show me my published campaigns.");
    await expect.element(question).toHaveStyle({ opacity: "1" });
    await expect.element(question).toBeInViewport();
    expect(window.scrollY).toBe(0);
  }
);

test("the opening picture stands finished with motion reduced", async () => {
  await prefer_motion("reduce");
  const { states, question } = await setup("h-0");
  expect(states()).toEqual([]);
  expect(getComputedStyle(question).opacity).toBe("1");
});
