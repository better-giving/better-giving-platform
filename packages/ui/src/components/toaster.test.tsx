import { afterEach, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";
import { Modal } from "./modal";
import { clear_toasts, show_toast, Toaster } from "./toaster";

afterEach(() => clear_toasts());

test("a press on a toast leaves the dialog under it open", async () => {
  const on_close = vi.fn();
  await render(
    <Toaster>
      <button type="button">Behind</button>
      <Modal open onClose={on_close}>
        <h2>Record the wire</h2>
      </Modal>
    </Toaster>
  );
  // the dialog takes outside presses once the page behind it is inert
  await expect
    .poll(() =>
      page.getByRole("button", { name: "Behind" }).element().closest("[inert]")
    )
    .not.toBeNull();

  show_toast({ type: "success", message: "Saved" });
  await page.getByText("Saved").click();
  expect(on_close).not.toHaveBeenCalled();

  // the toast holds focus after the press, so the first Escape is its own
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByText("Saved")).not.toBeInTheDocument();
  expect(on_close).not.toHaveBeenCalled();
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => on_close.mock.calls.length).toBe(1);
});

test("a toast raised before the Toaster mounts is shown when it does", async () => {
  show_toast({ type: "error", message: "The link has expired" });
  await render(<Toaster>{null}</Toaster>);
  await expect.element(page.getByText("The link has expired")).toBeVisible();
});

test("the newest toast lies on the others, and the pointer opens the pile", async () => {
  await render(<Toaster>{null}</Toaster>);
  show_toast({ type: "error", message: "First" });
  show_toast({ type: "error", message: "Second" });
  const box = (text: string) =>
    page
      .getByRole("listitem")
      .filter({ hasText: text })
      .element()
      .getBoundingClientRect();
  await expect.element(page.getByText("Second")).toBeVisible();
  await expect.poll(() => box("First").bottom > box("Second").top).toBe(true);

  await page.getByText("Second").hover();
  await expect
    .poll(() => Math.round(box("Second").top - box("First").bottom))
    .toBe(8);

  await page.getByRole("button", { name: "Dismiss" }).first().click();
  await expect.element(page.getByText("Second")).not.toBeInTheDocument();
  await expect.element(page.getByText("First")).toBeVisible();
});
