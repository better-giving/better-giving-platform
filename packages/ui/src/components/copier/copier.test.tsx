import { afterEach, describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { Copier } from "./copier";

// wcag 2.5.3: the accessible name has to contain the visible text, or voice
// control cannot say the words on the button. these assert what a user actually
// gets, per shape of call site.
describe("Copier: accessible name", () => {
  test("a glyph-only trigger is named 'Copy'", async () => {
    const screen = await render(<Copier text="abc" />);

    await expect
      .element(screen.getByRole("button"))
      .toHaveAccessibleName("Copy");
  });

  test("visible children are the name, unshadowed", async () => {
    const screen = await render(<Copier text="abc">Copy Instructions</Copier>);

    await expect
      .element(screen.getByRole("button"))
      .toHaveAccessibleName("Copy Instructions");
  });

  test("an explicit label wins over both", async () => {
    const screen = await render(<Copier text="abc" label="Copy API Key" />);

    await expect
      .element(screen.getByRole("button"))
      .toHaveAccessibleName("Copy API Key");
  });
});

describe("Copier: a press", () => {
  afterEach(() => vi.restoreAllMocks());

  test("copies the text, says so, and is ready again", async () => {
    const write = vi.spyOn(navigator.clipboard, "writeText");
    write.mockResolvedValue();
    const screen = await render(<Copier text="0xabc" />);
    const status = screen.getByRole("status");
    await expect.element(status).toBeEmptyDOMElement();

    await screen.getByRole("button", { name: "Copy" }).click();
    await expect.element(status).toHaveTextContent("Copied to clipboard");
    expect(write).toHaveBeenCalledExactlyOnceWith("0xabc");
    await expect.element(status).toBeEmptyDOMElement();
  });

  test("never claims a copy the browser refused", async () => {
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(
      new DOMException("denied", "NotAllowedError")
    );
    const screen = await render(<Copier text="0xabc" />);
    await screen.getByRole("button", { name: "Copy" }).click();
    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent("Couldn't copy");
  });
});
