import { createRoutesStub, Outlet } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";

const useConsent = vi.hoisted(() => vi.fn());
const init_client_sentry = vi.hoisted(() => vi.fn());

vi.mock("./use-consent", () => ({ useConsent }));
vi.mock("#/errors/sentry.client", () => ({ init_client_sentry }));

import { Layout } from "./root-layout";

function mount(root_data: Record<string, unknown> | undefined) {
  const Stub = createRoutesStub([
    {
      path: "/",
      id: "root",
      loader: () => root_data ?? null,
      Component: () => (
        <Layout>
          <Outlet />
        </Layout>
      ),
      children: [{ index: true, Component: () => <div>ok</div> }],
      HydrateFallback: () => null,
    },
  ]);
  return render(<Stub />);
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
  test("renders sentry meta tags, inits browser sentry, and enables consent when configured", async () => {
    await mount({
      cookie_consent: true,
      sentry_dsn: "https://key@bugsink.test/1",
      sentry_environment: "production",
    });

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

  test("omits sentry meta tags and keeps consent disabled when unconfigured", async () => {
    await mount({
      cookie_consent: false,
      sentry_dsn: null,
      sentry_environment: "staging",
    });

    await vi.waitFor(() => expect(useConsent).toHaveBeenCalledWith(false));
    expect(init_client_sentry).not.toHaveBeenCalled();
    expect(document.querySelector('meta[name="sentry-dsn"]')).toBeNull();
    expect(
      document.querySelector('meta[name="sentry-environment"]')
    ).toBeNull();
  });
});
