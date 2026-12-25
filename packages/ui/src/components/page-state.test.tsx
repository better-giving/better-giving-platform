import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { PageState } from "./page-state";

// react schedules its commit on a MessageChannel, which the fake clock leaves
// alone: one round trip through it lets a state update land
const paint = () =>
  new Promise<void>((done) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => done();
    port2.postMessage(0);
  });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("PageState 500", () => {
  const error = (extra: object = {}) => (
    <PageState
      kind="500"
      title="Something went wrong"
      body="Please try again."
      actions={<button type="button">Try again</button>}
      reference="REF-1234"
      {...extra}
    />
  );

  test("the alert is the message alone, not the buttons or the reference", async () => {
    const screen = await render(error());
    const alert = screen.getByRole("alert");
    await expect.element(alert).toMatchTextContent("Something went wrong");
    await expect.element(alert).toMatchTextContent("Please try again.");
    const text = alert.element().textContent ?? "";
    expect(text).not.toContain("Try again");
    expect(text).not.toContain("REF-1234");
    expect(
      screen
        .getByRole("heading", { level: 1 })
        .element()
        .closest("[role=alert]")
    ).toBe(alert.element());
  });

  test("busy sets aria-busy on the root", async () => {
    const screen = await render(error({ busy: true }));
    const root = screen.getByRole("alert").element()
      .parentElement as HTMLElement;
    expect(root.getAttribute("aria-busy")).toBe("true");
  });

  test("idle sets no aria-busy", async () => {
    const screen = await render(error({ busy: false }));
    const root = screen.getByRole("alert").element()
      .parentElement as HTMLElement;
    expect(root.hasAttribute("aria-busy")).toBe(false);
  });

  test("a 404 has no alert", async () => {
    const screen = await render(
      <PageState kind="404" title="Page not found" />
    );
    await expect
      .element(screen.getByRole("heading", { name: "Page not found" }))
      .toBeVisible();
    expect(screen.getByRole("alert").query()).toBeNull();
  });
});

describe("PageState focusOnMount", () => {
  test("moves focus to the title", async () => {
    const screen = await render(
      <PageState kind="403" title="Access denied" focusOnMount />
    );
    await expect
      .element(screen.getByRole("heading", { name: "Access denied" }))
      .toHaveFocus();
  });

  test("leaves focus where it was without it", async () => {
    const screen = await render(<PageState kind="403" title="Access denied" />);
    await expect
      .element(screen.getByRole("heading", { name: "Access denied" }))
      .toBeVisible();
    expect(
      document.activeElement === screen.getByRole("heading").element()
    ).toBe(false);
  });
});

describe("PageState copy reference", () => {
  const mount = () =>
    render(<PageState kind="500" title="Boom" reference="REF-9" />);
  const status = (screen: Awaited<ReturnType<typeof mount>>) =>
    screen.getByRole("status").element().textContent;

  test("copies the reference, says Copied, and clears after 2000ms", async () => {
    const write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue();
    const screen = await mount();
    expect(status(screen)).toBe("");
    // the fake clock goes in after mount so locator polling keeps real timers
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    (
      screen
        .getByRole("button", { name: "Copy reference" })
        .element() as HTMLElement
    ).click();
    await vi.advanceTimersByTimeAsync(0);
    await paint();
    expect(write).toHaveBeenCalledExactlyOnceWith("REF-9");
    expect(status(screen)).toBe("Copied");
    await vi.advanceTimersByTimeAsync(1999);
    expect(status(screen)).toBe("Copied");
    await vi.advanceTimersByTimeAsync(1);
    await paint();
    expect(status(screen)).toBe("");
  });

  test("a refused copy says nothing", async () => {
    const write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockRejectedValue(new Error("denied"));
    const screen = await mount();
    (
      screen
        .getByRole("button", { name: "Copy reference" })
        .element() as HTMLElement
    ).click();
    await vi.waitFor(() =>
      expect(write).toHaveBeenCalledExactlyOnceWith("REF-9")
    );
    // the rejection is handled on the next microtasks; one paint lets it land
    await paint();
    expect(status(screen)).toBe("");
  });

  test("labels override the fixed words", async () => {
    vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    const screen = await render(
      <PageState
        kind="500"
        title="Boom"
        reference="REF-9"
        labels={{ reference: "Code", copy: "Copy code", copied: "Done" }}
      />
    );
    await expect.element(screen.getByText("Code REF-9")).toBeVisible();
    expect(screen.getByText("Reference").query()).toBeNull();
    expect(
      screen.getByRole("button", { name: "Copy reference" }).query()
    ).toBeNull();
    await screen.getByRole("button", { name: "Copy code" }).click();
    await expect.element(screen.getByRole("status")).toHaveTextContent("Done");
  });
});

describe("PageState loading", () => {
  test("the first paint holds the line but an empty live region", () => {
    const html = renderToString(
      <PageState kind="loading" line="Loading campaigns…" />
    );
    const doc = new DOMParser().parseFromString(html, "text/html");
    expect(
      doc.querySelector(".sr-only")?.previousElementSibling?.textContent
    ).toBe("Loading campaigns…");
    expect(doc.querySelector(".sr-only")?.textContent).toBe("");
  });

  test("after mount the line is written into the region, and a new line replaces it", async () => {
    const screen = await render(
      <PageState kind="loading" line="Loading campaigns…" />
    );
    const status = screen.getByRole("status");
    expect(status.element().querySelector(".sr-only")?.textContent).toBe(
      "Loading campaigns…"
    );
    await screen.rerender(<PageState kind="loading" line="Still loading…" />);
    await vi.waitFor(() =>
      expect(status.element().querySelector(".sr-only")?.textContent).toBe(
        "Still loading…"
      )
    );
  });
});
