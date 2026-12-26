import { createRoutesStub } from "react-router";
import { expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import type { Route } from "./+types/route";

// the loader has its own tests, and reaches for the server
vi.mock("#/api/donate-loader", () => ({ loader: vi.fn() }));

import Page from "./route";

test("the older widget keeps its pasted heading over the site's main form", async () => {
  const Stub = createRoutesStub([
    {
      path: "/donate-widget/:id",
      Component: Page as any,
      HydrateFallback: () => null,
      loader: () =>
        ({
          id: 20,
          arrived: "20",
          base_url: "https://example.org",
          endow: { id: 20, name: "Harbor Nonprofit" },
          site_form: "https://harbor.invalid/forms/main",
        }) as Route.ComponentProps["loaderData"],
    },
  ]);
  const screen = await render(
    <Stub
      initialEntries={[
        "/donate-widget/20?isTitleShown=true&title=Give%20today",
      ]}
    />
  );

  await expect
    .element(screen.getByRole("heading", { name: "Give today" }))
    .toBeVisible();
  const frame = screen.getByTitle("Donate to Harbor Nonprofit");
  await expect.element(frame).toBeInTheDocument();
  const src = new URL((frame.element() as HTMLIFrameElement).src);
  expect(src.origin + src.pathname).toBe("https://harbor.invalid/forms/main");
  expect(src.searchParams.get("embed")).toBe("20");
});
