import {
  Component,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import type { HydrationOptions } from "react-dom/client";
import { createRoutesStub, data } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { client_integrations } from "#/errors/integrations";
import { read_sentry_meta, SentryConfigContext } from "#/errors/sentry-config";

const init = vi.hoisted(() => vi.fn());
const hydrate_root = vi.hoisted(() => vi.fn());
const capture_exception = vi.hoisted(() => vi.fn());
vi.mock("@sentry/react-router", () => ({ init }));
vi.mock("@sentry/core", () => ({ captureException: capture_exception }));
// the entry hydrates `document` at import; the test page has nothing to hydrate
vi.mock("react-dom/client", () => ({ hydrateRoot: hydrate_root }));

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

// `HydratedRouter` keeps a boundary of its own above the root route's
class OuterBoundary extends Component<{ children: ReactNode }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? "Application Error" : this.props.children;
  }
}

describe("a page crash in the browser", () => {
  // a react root with the entry's own options, showing one route
  async function visit(route: {
    Component: () => null;
    loader?: () => never;
    ErrorBoundary: () => ReactElement;
  }) {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    hydrate_client();
    await vi.waitFor(() => expect(hydrate_root).toHaveBeenCalledOnce());
    const options = hydrate_root.mock.calls[0]![2] as HydrationOptions;

    const { createRoot } =
      await vi.importActual<typeof import("react-dom/client")>(
        "react-dom/client"
      );
    const Stub = createRoutesStub([
      { path: "/", HydrateFallback: () => null, ...route },
    ]);
    const container = document.createElement("div");
    const root = createRoot(container, options);
    root.render(
      <OuterBoundary>
        <Stub />
      </OuterBoundary>
    );
    await vi.waitFor(() => expect(container.textContent).not.toBe(""));
    const text = container.textContent;
    root.unmount();
    return text;
  }

  const Fallback = () => <p>went wrong</p>;

  test("is reported once when the page fails to render", async () => {
    const crash = new TypeError("URL.canParse is not a function");
    const text = await visit({
      Component: () => {
        throw crash;
      },
      ErrorBoundary: Fallback,
    });

    expect(text).toBe("went wrong");
    expect(capture_exception).toHaveBeenCalledOnce();
    expect(capture_exception.mock.calls[0]![0]).toBe(crash);
  });

  test("is reported once when the error page fails to render too", async () => {
    const crash = () => {
      throw new TypeError("URL.canParse is not a function");
    };
    const text = await visit({ Component: crash, ErrorBoundary: crash });

    expect(text).toBe("Application Error");
    expect(capture_exception).toHaveBeenCalledOnce();
  });

  test.each([
    ["the server's loader failed", () => new Error("Unexpected Server Error")],
    ["the page was not found", () => data("not found", { status: 404 })],
  ])("is not reported when %s", async (_, thrown) => {
    const text = await visit({
      loader: () => {
        throw thrown();
      },
      Component: () => null,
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
