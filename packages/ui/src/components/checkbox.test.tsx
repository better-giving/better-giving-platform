import { createRef, useState } from "react";
import { describe, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { Checkbox } from "./checkbox";

function Controlled() {
  const [on, set_on] = useState(false);
  return (
    <Checkbox
      name="hide_bg_tip"
      checked={on}
      onChange={(e) => set_on(e.target.checked)}
    >
      Hide Better Giving tip
    </Checkbox>
  );
}

describe("Checkbox", () => {
  test("a click on the label toggles the box and the checked state follows", async () => {
    const screen = await render(<Controlled />);
    const box = screen.getByRole("checkbox", {
      name: "Hide Better Giving tip",
    });
    await expect.element(box).not.toBeChecked();
    await screen.getByText("Hide Better Giving tip").click();
    await expect.element(box).toBeChecked();
    await box.click();
    await expect.element(box).not.toBeChecked();
  });

  test("space toggles it from the keyboard", async () => {
    const screen = await render(<Controlled />);
    const box = screen.getByRole("checkbox", {
      name: "Hide Better Giving tip",
    });
    await userEvent.tab();
    await expect.element(box).toHaveFocus();
    await userEvent.keyboard(" ");
    await expect.element(box).toBeChecked();
    await userEvent.keyboard(" ");
    await expect.element(box).not.toBeChecked();
  });

  test("the box is drawn by the checkbox utility, not the UA: fill changes when checked", async () => {
    const screen = await render(<Controlled />);
    const el = screen
      .getByRole("checkbox", { name: "Hide Better Giving tip" })
      .element() as HTMLInputElement;
    expect(getComputedStyle(el).appearance).toBe("none");
    const rest = getComputedStyle(el).backgroundColor;
    el.click();
    await expect
      .poll(() => getComputedStyle(el).backgroundColor)
      .not.toBe(rest);
  });

  test("indeterminate reads as mixed, and is set again on the next commit after a press clears it", async () => {
    // the caller keeps it mixed: a press clears the property behind react,
    // and only the per-commit effect puts it back
    function Mixed() {
      const [presses, set_presses] = useState(0);
      return (
        <Checkbox indeterminate onChange={() => set_presses((n) => n + 1)}>
          All gifts {presses}
        </Checkbox>
      );
    }
    const screen = await render(<Mixed />);
    const box = screen.getByRole("checkbox", { name: "All gifts" });
    await expect.element(box).toBePartiallyChecked();
    expect((box.element() as HTMLInputElement).indeterminate).toBe(true);

    await box.click();
    await expect.element(screen.getByText("All gifts 1")).toBeInTheDocument();
    expect((box.element() as HTMLInputElement).indeterminate).toBe(true);
    await expect.element(box).toBePartiallyChecked();
  });

  test("indeterminate={false} clears the mixed state", async () => {
    const screen = await render(<Checkbox indeterminate>All gifts</Checkbox>);
    const box = screen.getByRole("checkbox", { name: "All gifts" });
    await expect.element(box).toBePartiallyChecked();
    await screen.rerender(<Checkbox indeterminate={false}>All gifts</Checkbox>);
    await expect.element(box).not.toBePartiallyChecked();
  });

  test("an error sets aria-invalid and is described after the caller's ids", async () => {
    const screen = await render(
      <>
        <p id="terms-note">Read them first.</p>
        <Checkbox name="terms" error="required" aria-describedby="terms-note">
          I agree to the terms
        </Checkbox>
      </>
    );
    const box = screen.getByRole("checkbox", { name: "I agree to the terms" });
    await expect.element(box).toHaveAttribute("aria-invalid", "true");
    await expect
      .element(box)
      .toHaveAccessibleDescription("Read them first. required");
    expect(box.element().getAttribute("aria-describedby")?.split(" ")[0]).toBe(
      "terms-note"
    );

    await screen.rerender(
      <>
        <p id="terms-note">Read them first.</p>
        <Checkbox name="terms" aria-describedby="terms-note">
          I agree to the terms
        </Checkbox>
      </>
    );
    await expect.element(box).not.toHaveAttribute("aria-invalid");
    await expect.element(box).toHaveAttribute("aria-describedby", "terms-note");
    await expect
      .element(screen.getByText("required", { exact: true }))
      .not.toBeInTheDocument();
  });

  test("a callback ref gets the input, keeps it across re-renders, and gets null on unmount", async () => {
    const ref = vi.fn();
    const screen = await render(<Checkbox ref={ref}>Receipt</Checkbox>);
    const el = screen.getByRole("checkbox", { name: "Receipt" }).element();
    expect(ref.mock.calls).toEqual([[el]]);

    await screen.rerender(<Checkbox ref={ref}>Receipt again</Checkbox>);
    expect(ref.mock.calls).toEqual([[el]]);

    await screen.unmount();
    expect(ref.mock.calls).toEqual([[el], [null]]);
  });

  test("a callback ref's own cleanup runs on unmount instead of a null call", async () => {
    const cleanup = vi.fn();
    const ref = vi.fn(() => cleanup);
    const screen = await render(<Checkbox ref={ref}>Receipt</Checkbox>);
    expect(ref).toHaveBeenCalledOnce();
    await screen.unmount();
    expect(cleanup).toHaveBeenCalledOnce();
    expect(ref).toHaveBeenCalledOnce();
  });

  test("an object ref gets the input and is cleared on unmount", async () => {
    const ref = createRef<HTMLInputElement>();
    const screen = await render(<Checkbox ref={ref}>Receipt</Checkbox>);
    expect(ref.current).toBe(
      screen.getByRole("checkbox", { name: "Receipt" }).element()
    );
    await screen.unmount();
    expect(ref.current).toBeNull();
  });

  test("disabled: does not toggle", async () => {
    const screen = await render(
      <Checkbox name="locked" disabled>
        Locked option
      </Checkbox>
    );
    const box = screen.getByRole("checkbox", { name: "Locked option" });
    await expect.element(box).toBeDisabled();
    await screen.getByText("Locked option").click({ force: true });
    await expect.element(box).not.toBeChecked();
  });
});
