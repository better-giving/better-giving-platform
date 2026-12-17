import { createRoutesStub, Outlet } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";

const useConsent = vi.hoisted(() => vi.fn());
const init_client_sentry = vi.hoisted(() => vi.fn());

vi.mock("./use-consent", () => ({ useConsent }));
vi.mock("#/errors/sentry.client", () => ({ init_client_sentry }));

import {
  type ISentryConfig,
  SentryConfigContext,
} from "#/errors/sentry-config";
import { Layout } from "./root-layout";

function mount(
  root_data: Record<string, unknown> | undefined,
  sentry_config: ISentryConfig | null,
  options?: { throw_root_loader?: boolean }
) {
  const Stub = createRoutesStub([
    {
      path: "/",
      id: "root",
      loader: () => {
        if (options?.throw_root_loader) {
          throw new Error("root loader failed");
        }
        return root_data ?? null;
      },
      Component: () => (
        <Layout>
          <Outlet />
        </Layout>
      ),
      ErrorBoundary: () => (
        <Layout>
          <div>root error boundary</div>
        </Layout>
      ),
      children: [{ index: true, Component: () => <div>ok</div> }],
      HydrateFallback: () => null,
    },
  ]);
  return render(
    <SentryConfigContext value={sentry_config}>
      <Stub />
    </SentryConfigContext>
  );
}

afterEach(async () => {
  await cleanup();
  useConsent.mockReset();
  init_client_sentry.mockReset();
  for (const el of document.head.querySelectorAll(
    'meta[name="sentry-dsn"], meta[name="sentry-environment"]'
  )) {
    el.remove();
  }
});

describe("Layout runtime config wiring", () => {
  test("renders trimmed sentry meta tags, inits browser sentry, and enables consent when configured", async () => {
    const screen = await mount(
      { cookie_consent: true },
      {
        dsn: "  https://key@bugsink.test/1  ",
        environment: "  production  ",
      }
    );

    await expect.element(screen.getByText("ok")).toBeVisible();
    await vi.waitFor(() =>
      expect(init_client_sentry).toHaveBeenCalledWith(
        "https://key@bugsink.test/1",
        "production"
      )
    );
    expect(useConsent).toHaveBeenLastCalledWith(true);
    expect(
      document.querySelector('meta[name="sentry-dsn"]')?.getAttribute("content")
    ).toBe("https://key@bugsink.test/1");
    expect(
      document
        .querySelector('meta[name="sentry-environment"]')
        ?.getAttribute("content")
    ).toBe("production");
  });

  test("keeps sentry meta tags and browser init active when the root loader throws", async () => {
    const error_spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const screen = await mount(
        undefined,
        {
          dsn: "https://key@bugsink.test/1",
          environment: "production",
        },
        { throw_root_loader: true }
      );

      await expect
        .element(screen.getByText("root error boundary"))
        .toBeVisible();
      await vi.waitFor(() =>
        expect(init_client_sentry).toHaveBeenCalledWith(
          "https://key@bugsink.test/1",
          "production"
        )
      );
      expect(useConsent).toHaveBeenLastCalledWith(false);
      expect(
        document
          .querySelector('meta[name="sentry-dsn"]')
          ?.getAttribute("content")
      ).toBe("https://key@bugsink.test/1");
      expect(
        document
          .querySelector('meta[name="sentry-environment"]')
          ?.getAttribute("content")
      ).toBe("production");
    } finally {
      error_spy.mockRestore();
    }
  });

  test("omits sentry-environment when only a valid dsn is configured", async () => {
    const screen = await mount(
      { cookie_consent: false },
      { dsn: "https://key@bugsink.test/1", environment: "   " }
    );

    await expect.element(screen.getByText("ok")).toBeVisible();
    await vi.waitFor(() =>
      expect(init_client_sentry).toHaveBeenCalledWith(
        "https://key@bugsink.test/1",
        undefined
      )
    );
    expect(
      document.querySelector('meta[name="sentry-dsn"]')?.getAttribute("content")
    ).toBe("https://key@bugsink.test/1");
    expect(
      document.querySelector('meta[name="sentry-environment"]')
    ).toBeNull();
  });

  test.each<[string, ISentryConfig | null]>([
    ["null dsn", { dsn: null, environment: "staging" }],
    ["whitespace-only dsn", { dsn: "   ", environment: "production" }],
    ["null context", null],
  ])("omits sentry meta tags and skips init for %s", async (_label, config) => {
    const screen = await mount({ cookie_consent: false }, config);

    await expect.element(screen.getByText("ok")).toBeVisible();
    expect(useConsent).toHaveBeenLastCalledWith(false);
    expect(init_client_sentry).not.toHaveBeenCalled();
    expect(document.querySelector('meta[name="sentry-dsn"]')).toBeNull();
    expect(
      document.querySelector('meta[name="sentry-environment"]')
    ).toBeNull();
  });
});
