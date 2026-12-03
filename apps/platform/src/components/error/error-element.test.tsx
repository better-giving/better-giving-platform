import { createRoutesStub, data } from "react-router";
import { describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { GENERIC_ERROR_MESSAGE } from "@/constants/common";
import { ErrorElement } from "./error-element";

type StubRoute = Parameters<typeof createRoutesStub>[0][number];

const failing = (path: string, loader: StubRoute["loader"]): StubRoute => ({
  path,
  loader,
  Component: () => <p>Page content</p>,
  ErrorBoundary: ErrorElement,
});

async function open(route: StubRoute, entry: string) {
  const Stub = createRoutesStub([route]);
  return render(<Stub initialEntries={[entry]} />);
}

const href_of = (el: Element) => el.getAttribute("href");

describe("ErrorElement for a route error response", () => {
  test.each([
    {
      status: 403,
      code: "403",
      title: "Access denied",
      body: "You don't have permission to access this resource.",
    },
    {
      status: 404,
      code: "404",
      title: "Page not found",
      body: "We couldn't find what you're looking for.",
    },
  ])("$status shows $title with a Go back link and no retry", async (c) => {
    const screen = await open(
      failing("/somewhere", () => {
        throw data(null, { status: c.status });
      }),
      "/somewhere"
    );
    const heading = screen.getByRole("heading", { level: 1 });
    await expect.element(heading).toHaveTextContent(c.title);
    await expect.element(heading).toHaveFocus();
    await expect.element(screen.getByText(c.body)).toBeVisible();
    await expect
      .element(screen.getByText(c.code, { exact: true }))
      .toBeVisible();
    expect(
      href_of(screen.getByRole("link", { name: "Go back" }).element())
    ).toBe("/marketplace");
    expect(
      screen.getByRole("button", { name: "Try again" }).query()
    ).toBeNull();
    expect(screen.getByRole("alert").query()).toBeNull();
  });

  test.each([
    ["/admin/42/campaigns", "/admin/42"],
    ["/dashboard/donations", "/dashboard"],
    ["/platform/banking", "/platform"],
  ])("Go back from %s leads to %s", async (entry, back) => {
    const screen = await open(
      failing("*", () => {
        throw data(null, { status: 404 });
      }),
      entry
    );
    await expect
      .element(screen.getByRole("link", { name: "Go back" }))
      .toBeVisible();
    expect(
      href_of(screen.getByRole("link", { name: "Go back" }).element())
    ).toBe(back);
  });

  test("500 is an alert with Try again, which revalidates and shows Trying again… while it runs", async () => {
    let calls = 0;
    let release: () => void = () => {};
    const loader = vi.fn(async () => {
      calls++;
      if (calls === 1) throw data(null, { status: 500 });
      // the retry stays in flight until the test lets it go
      await new Promise<void>((r) => {
        release = r;
      });
      return null;
    });
    const screen = await open(failing("/flaky", loader), "/flaky");
    const alert = screen.getByRole("alert");
    await expect.element(alert).toMatchTextContent("Something went wrong");
    await expect
      .element(alert)
      .toMatchTextContent("Something went wrong on our end. Please try again.");
    expect(loader).toHaveBeenCalledTimes(1);

    await screen.getByRole("button", { name: "Try again" }).click();

    await expect
      .element(screen.getByRole("button", { name: /Trying again/ }))
      .toBeVisible();
    expect(loader).toHaveBeenCalledTimes(2);
    const root = screen.getByRole("alert").element()
      .parentElement as HTMLElement;
    expect(root.getAttribute("aria-busy")).toBe("true");

    release();
    await expect.element(screen.getByText("Page content")).toBeVisible();
    expect(screen.getByRole("alert").query()).toBeNull();
  });
});

describe("ErrorElement for an unexpected error", () => {
  test("says Oops with Reload and Go back, and no retry", async () => {
    const screen = await open(
      failing("/admin/7/x", () => {
        throw new Error("kaboom");
      }),
      "/admin/7/x"
    );
    const alert = screen.getByRole("alert");
    await expect
      .element(alert)
      .toMatchTextContent("Oops, something went wrong");
    await expect.element(alert).toMatchTextContent(GENERIC_ERROR_MESSAGE);
    await expect
      .element(screen.getByRole("button", { name: "Reload" }))
      .toBeVisible();
    expect(
      href_of(screen.getByRole("link", { name: "Go back" }).element())
    ).toBe("/admin/7");
    expect(
      screen.getByRole("button", { name: "Try again" }).query()
    ).toBeNull();
    await expect
      .element(screen.getByRole("heading", { level: 1 }))
      .toHaveFocus();
  });

  test("an error response with an unmapped status is the unknown branch too", async () => {
    const screen = await open(
      failing("/teapot", () => {
        throw data(null, { status: 418 });
      }),
      "/teapot"
    );
    await expect
      .element(screen.getByRole("alert"))
      .toMatchTextContent("Oops, something went wrong");
    await expect
      .element(screen.getByRole("button", { name: "Reload" }))
      .toBeVisible();
  });
});
