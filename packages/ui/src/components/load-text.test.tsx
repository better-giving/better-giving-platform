import { Check } from "lucide-react";
import { describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { LoadText } from "./load-text";

/** what a browser's translation does to a page: each text node that isn't blank
 *  is replaced by a new one, inside elements of the browser's own */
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
