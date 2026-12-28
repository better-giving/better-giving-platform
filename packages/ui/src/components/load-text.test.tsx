import { Check } from "lucide-react";
import { describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { LoadText } from "./load-text";

/** what a browser's translation does to a page: every piece of text is taken
 *  out and put back inside elements of the browser's own */
function translate(root: Node) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  for (const text of texts) {
    if (!text.data.trim()) continue;
    const outer = document.createElement("font");
    const inner = document.createElement("font");
    inner.append(`[${text.data}]`);
    outer.append(inner);
    text.replaceWith(outer);
  }
}

describe("LoadText on a translated page", () => {
  test("the label gives way to the loading text and comes back", async () => {
    const ui = (is_loading: boolean) => (
      <button type="button" className="btn">
        <LoadText is_loading={is_loading} text="Processing...">
          Donate now
        </LoadText>
      </button>
    );
    const screen = await render(ui(false));
    const btn = screen.getByRole("button");

    translate(screen.container);
    await expect.element(btn).toHaveTextContent("[Donate now]");

    await screen.rerender(ui(true));
    await expect.element(btn).toHaveTextContent("Processing...");

    translate(screen.container);
    await screen.rerender(ui(false));
    await expect.element(btn).toHaveTextContent("Donate now");
  });

  test("a label in pieces changes whole, with an icon joining it", async () => {
    const ui = (done: boolean) => (
      <button type="button" className="btn">
        <LoadText>
          {done ? <Check data-testid="check" aria-hidden="true" /> : null}
          {done ? "Saved" : "Save"} for {done ? "Ann" : "you"}
        </LoadText>
      </button>
    );
    const screen = await render(ui(false));
    translate(screen.container);

    await screen.rerender(ui(true));
    await expect.element(screen.getByTestId("check")).toBeInTheDocument();
    await expect
      .element(screen.getByRole("button"))
      .toHaveTextContent("Saved for Ann");
  });
});

test("in a .btn, a label beside an icon keeps the button's width", async () => {
  const name = "Ann";
  const label = (
    <>
      <Check aria-hidden="true" /> Save for {name}
    </>
  );
  const screen = await render(
    <div className="flex">
      <button type="button" className="btn" data-testid="bare">
        {label}
      </button>
      <button type="button" className="btn" data-testid="load">
        <LoadText>
          <Check aria-hidden="true" /> Save for {name}
        </LoadText>
      </button>
    </div>
  );
  const width = (id: string) =>
    screen.getByTestId(id).element().getBoundingClientRect().width;
  expect(width("load")).toBe(width("bare"));
});

test("in a .btn, a spinner with no loading text sits in the middle", async () => {
  const screen = await render(
    <button type="button" className="btn btn-icon" aria-label="Save">
      <LoadText is_loading text="" />
    </button>
  );
  const btn = screen.getByRole("button").element();
  const middle = (el: Element) => {
    const { left, width } = el.getBoundingClientRect();
    return left + width / 2;
  };
  // under a pixel off is the browser's rounding
  expect(middle(btn.querySelector("svg") as Element)).toBeCloseTo(
    middle(btn),
    0
  );
});
