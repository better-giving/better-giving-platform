import { HttpResponse, http } from "msw";
import { useState } from "react";
import { renderToString } from "react-dom/server";
import { useController, useForm } from "react-hook-form";
import { safeParse } from "valibot";
import { expect, onTestFinished, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";
import { mswWorker } from "#/setup-tests-browser";
import { DocUpload } from "./doc-upload";
import { type UploadValue, upload_value } from "./types";

const SAVED =
  "https://private.example/docs/u/annual%20budget-0123456789abcdef.pdf";

function Doc({ on_value }: { on_value: (value: UploadValue) => void }) {
  const [value, set_value] = useState<UploadValue>(SAVED);
  return (
    <DocUpload
      label="Budget"
      value={value}
      on_change={(next) => {
        set_value(next);
        on_value(next);
      }}
      spec={{ types: ["application/pdf"], max_size: 4e6 }}
    />
  );
}

test("a stored document opens by the name it was uploaded under, through the checked route", async () => {
  const screen = await render(<Doc on_value={vi.fn()} />);

  const link = screen.getByRole("link", { name: /^annual budget\.pdf/ });
  await expect
    .element(link)
    .toHaveAttribute(
      "href",
      `${window.location.origin}/api/docs?ref=${encodeURIComponent(SAVED)}`
    );
});

test("a stored document shows its name before the page hydrates, with no link yet", () => {
  const html = renderToString(<Doc on_value={vi.fn()} />);

  expect(html).toContain("annual budget.pdf");
  expect(html).not.toContain("/api/docs");
});

test("a replacement that fails on the server leaves the stored document in place", async () => {
  mswWorker.use(
    http.post("/api/file-upload", () => new HttpResponse(null, { status: 500 }))
  );
  const on_value = vi.fn();
  const screen = await render(<Doc on_value={on_value} />);
  const input = screen.container.querySelector("input[type='file']")!;

  await userEvent.upload(
    input,
    new File(["%PDF"], "new.pdf", { type: "application/pdf" })
  );

  await expect.element(screen.getByText("The upload failed.")).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: /^annual budget\.pdf/ }))
    .toBeVisible();
  expect(on_value).toHaveBeenLastCalledWith(SAVED);
});

test("an upload stops when its field leaves the page, and the form keeps the stored document", async () => {
  const sent = vi
    .spyOn(window, "fetch")
    .mockReturnValue(new Promise<Response>(() => {}));
  onTestFinished(() => sent.mockRestore());
  const on_value = vi.fn();
  const screen = await render(<Doc on_value={on_value} />);
  await userEvent.upload(
    screen.container.querySelector("input[type='file']")!,
    new File(["%PDF"], "new.pdf", { type: "application/pdf" })
  );
  await expect
    .element(screen.getByRole("button", { name: "Cancel" }))
    .toBeVisible();

  await screen.unmount();

  expect(sent.mock.lastCall?.[1]?.signal?.aborted).toBe(true);
  expect(on_value).toHaveBeenLastCalledWith(SAVED);
});

test("a document that finished uploading stays in the form when its field leaves the page", async () => {
  const url = "https://private.example/docs/u/new-0123456789abcdef.pdf";
  mswWorker.use(
    http.post("/api/file-upload", () => HttpResponse.json({ url }))
  );
  const on_value = vi.fn();
  const screen = await render(<Doc on_value={on_value} />);
  await userEvent.upload(
    screen.container.querySelector("input[type='file']")!,
    new File(["%PDF"], "new.pdf", { type: "application/pdf" })
  );
  await expect
    .element(screen.getByRole("link", { name: /^new\.pdf/ }))
    .toBeVisible();

  await screen.unmount();

  expect(on_value).toHaveBeenLastCalledWith(url);
});

function RequiredDoc() {
  const { control, handleSubmit } = useForm({ defaultValues: { doc: "" } });
  const { field, fieldState } = useController({
    control,
    name: "doc",
    rules: {
      validate: (v) =>
        safeParse(upload_value({ required: true }), v).issues?.[0].message ??
        true,
    },
  });
  return (
    <form onSubmit={handleSubmit(() => {})}>
      <DocUpload
        ref={field.ref}
        label="Budget"
        required
        value={field.value}
        on_change={field.onChange}
        spec={{ types: ["application/pdf"], max_size: 4e6 }}
        error={fieldState.error?.message}
      />
      <button type="submit">Save</button>
    </form>
  );
}

test("a file that isn't what its name says is refused with the reason, and no retry", async () => {
  mswWorker.use(
    http.post("/api/file-upload", () => new HttpResponse(null, { status: 415 }))
  );
  const screen = await render(<RequiredDoc />);

  await userEvent.upload(
    screen.container.querySelector("input[type='file']")!,
    new File(["a picture"], "budget.pdf", { type: "application/pdf" })
  );
  const reason = screen.getByText(
    "budget.pdf holds a different type of file than its name says."
  );
  await expect.element(reason).toBeVisible();
  await screen.getByRole("button", { name: "Save" }).click();

  await expect
    .element(screen.getByRole("button", { name: /^Budget/ }))
    .toHaveFocus();
  await expect.element(reason).toBeVisible();
  expect(screen.getByRole("button", { name: "Try again" }).query()).toBeNull();
});
