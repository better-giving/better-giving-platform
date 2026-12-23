import { isValidElement, type ReactElement, type ReactNode } from "react";
import type { RouteObject, RouterProviderProps } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ErrorBoundaryClass } from "#/components/error";
import { client_integrations } from "#/errors/integrations";
import { read_sentry_meta, SentryConfigContext } from "#/errors/sentry-config";

const init = vi.hoisted(() => vi.fn());
const hydrate_root = vi.hoisted(() => vi.fn());
const capture_exception = vi.hoisted(() => vi.fn());
vi.mock("@sentry/react-router", () => ({ init }));
vi.mock("@sentry/core", () => ({ captureException: capture_exception }));
// the entry hydrates `document` at import; the test page has nothing to hydrate
vi.mock("react-dom/client", () => ({ hydrateRoot: hydrate_root }));

// `HydratedRouter` reads its routes from the server's page. this one takes them
// from the test, and keeps the boundary the real one has above the root route
const routes = vi.hoisted(() => ({ current: [] as RouteObject[] }));
vi.mock("react-router/dom", async () => {
  const { Component, useState } = await import("react");
  const { createMemoryRouter, RouterProvider } = await import("react-router");
  class OuterBoundary extends Component<{ children: ReactNode }> {
    override state = { failed: false };
    static getDerivedStateFromError() {
      return { failed: true };
    }
    override render() {
      return this.state.failed ? "Application Error" : this.props.children;
    }
  }
  return {
    HydratedRouter: (props: Omit<RouterProviderProps, "router">) => {
      const [router] = useState(() => createMemoryRouter(routes.current));
      return (
        <OuterBoundary>
          <RouterProvider {...props} router={router} />
        </OuterBoundary>
      );
    },
  };
});

import { hydrate_client } from "./entry.client";

function add_meta(name: string, content: string) {
  const el = document.createElement("meta");
  el.name = name;
  el.content = content;
  document.head.append(el);
}

beforeEach(() => {
  init.mockClear();
  hydrate_root.mockClear();
  capture_exception.mockClear();
  vi.spyOn(window, "addEventListener").mockImplementation(() => {});
});

afterEach(() => {
  for (const el of document.head.querySelectorAll(
    'meta[name="sentry-dsn"], meta[name="sentry-environment"]'
  )) {
    el.remove();
  }
});

test("skips sentry init and hydrates with a null dsn when no sentry-dsn meta tag is rendered", async () => {
  hydrate_client();

  expect(init).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(hydrate_root).toHaveBeenCalledOnce());
  const strict_tree = hydrate_root.mock.calls[0]![1] as ReactElement<{
    children: ReactElement<{ value: unknown }>;
  }>;
  expect(isValidElement(strict_tree.props.children)).toBe(true);
  expect(strict_tree.props.children.type).toBe(SentryConfigContext);
  expect(strict_tree.props.children.props.value).toStrictEqual({
    dsn: null,
    environment: undefined,
  });
});

test("inits sentry with the filtered integrations and hydrates with the same context when the sentry-dsn meta tag is present", async () => {
  add_meta("sentry-dsn", "https://key@o0.ingest.sentry.io/0");
  add_meta("sentry-environment", "production");

  hydrate_client();

  expect(init).toHaveBeenCalledOnce();
  expect(init.mock.calls[0]![0]).toMatchObject({
    dsn: "https://key@o0.ingest.sentry.io/0",
    environment: "production",
    integrations: client_integrations,
  });
  await vi.waitFor(() => expect(hydrate_root).toHaveBeenCalledOnce());
  const strict_tree = hydrate_root.mock.calls[0]![1] as ReactElement<{
    children: ReactElement<{ value: unknown }>;
  }>;
  expect(isValidElement(strict_tree.props.children)).toBe(true);
  expect(strict_tree.props.children.type).toBe(SentryConfigContext);
  expect(strict_tree.props.children.props.value).toStrictEqual({
    dsn: "https://key@o0.ingest.sentry.io/0",
    environment: "production",
  });
});

describe("a page crash in the browser", () => {
  // the entry's own tree and root options, showing one route
  async function visit(route: RouteObject) {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    routes.current = [{ path: "/", HydrateFallback: () => null, ...route }];
    hydrate_client();
    await vi.waitFor(() => expect(hydrate_root).toHaveBeenCalledOnce());
    const [, tree, options] = hydrate_root.mock.calls[0]!;

    const { createRoot } =
      await vi.importActual<typeof import("react-dom/client")>(
        "react-dom/client"
      );
    const container = document.createElement("div");
    const root = createRoot(container, options);
    root.render(tree);
    await vi.waitFor(() => expect(container.textContent).not.toBe(""));
    const text = container.textContent;
    root.unmount();
    return text;
  }

  const Fallback = () => <p>went wrong</p>;
  const Crash = () => {
    throw new TypeError("URL.canParse is not a function");
  };

  test.each([
    [
      "the page fails to render",
      { Component: Crash, ErrorBoundary: Fallback },
      "went wrong",
    ],
    [
      "the error page fails to render too",
      { Component: Crash, ErrorBoundary: Crash },
      "Application Error",
    ],
    [
      "a part of the page with its own fallback fails to render",
      {
        Component: () => (
          <ErrorBoundaryClass fallback={<Fallback />}>
            <Crash />
          </ErrorBoundaryClass>
        ),
      },
      "went wrong",
    ],
  ])("is reported once when %s", async (_, route, shown) => {
    expect(await visit(route)).toBe(shown);

    expect(capture_exception).toHaveBeenCalledOnce();
    const [error, hint] = capture_exception.mock.calls[0]!;
    expect(error).toHaveProperty("message", "URL.canParse is not a function");
    expect(JSON.stringify(hint)).toContain("at Crash");
  });

  test("is not reported when it is the server's loader that failed", async () => {
    const text = await visit({
      loader: () => {
        throw new Error("Unexpected Server Error");
      },
      ErrorBoundary: Fallback,
    });

    expect(text).toBe("went wrong");
    expect(capture_exception).not.toHaveBeenCalled();
  });
});

describe("read_sentry_meta", () => {
  test("trims whitespace around meta tag values", () => {
    add_meta("sentry-dsn", "  https://key@o0.ingest.sentry.io/0  ");
    add_meta("sentry-environment", "  production  ");

    expect(read_sentry_meta()).toStrictEqual({
      dsn: "https://key@o0.ingest.sentry.io/0",
      environment: "production",
    });
  });

  test("collapses whitespace-only dsn and environment values to null and undefined", () => {
    add_meta("sentry-dsn", "   ");
    add_meta("sentry-environment", "   ");

    expect(read_sentry_meta()).toStrictEqual({
      dsn: null,
      environment: undefined,
    });
  });

  test("returns a valid dsn with undefined environment when sentry-environment is omitted", () => {
    add_meta("sentry-dsn", "https://key@o0.ingest.sentry.io/0");

    expect(read_sentry_meta()).toStrictEqual({
      dsn: "https://key@o0.ingest.sentry.io/0",
      environment: undefined,
    });
  });
});
