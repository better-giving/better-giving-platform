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
