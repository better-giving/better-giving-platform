import { createElement as h, Suspense, use } from "react";
import {
  Await,
  createRequestHandler,
  type EntryContext,
  Outlet,
  Scripts,
  type ServerBuild,
  useAsyncValue,
  useLoaderData,
} from "react-router";
import { jsx } from "react/jsx-runtime";
import { describe, expect, test, vi } from "vitest";
import { report_error } from "#/errors/report";
import type { ISentryConfig } from "#/errors/sentry-config";
import { Layout } from "#/root-layout";
import { render_html } from "./render-html";

vi.mock("#/errors/report", async (original) => ({
  ...(await original<typeof import("#/errors/report")>()),
  report_error: vi.fn(),
}));

const BOT = "Googlebot/2.1 (+http://www.google.com/bot.html)";
const BROWSER =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

const Root = () => h("html", null, h("body", null, h(Outlet), h(Scripts)));

function Story() {
  return h("p", null, useAsyncValue() as string);
}

function Page() {
  const { story } = useLoaderData() as { story: Promise<string> };
  return h(
    "main",
    null,
    h("h1", null, "Acme"),
    h(
      Suspense,
      { fallback: h("p", null, "Loading story") },
      jsx(Await, { resolve: story, children: h(Story) })
    )
  );
}

function ShellThrows(): never {
  throw new Error("shell render failed");
}

function BoundaryThrows(): never {
  throw new Error("boundary render failed");
}

const Recoverable = () =>
  h(
    "main",
    null,
    h("p", null, "Outside the boundary"),
    h(
      Suspense,
      { fallback: h("p", null, "Boundary fallback") },
      h(BoundaryThrows)
    )
  );

function LateThrows() {
  const { late } = useLoaderData() as { late: Promise<never> };
  return use(late);
}

const LateRecoverable = () =>
  h(
    "main",
    null,
    h("p", null, "Outside the boundary"),
    h(Suspense, { fallback: h("p", null, "Boundary fallback") }, h(LateThrows))
  );

// long enough that the shell is always flushed first
const SETTLE_MS = 200;

const asset = (id: string, path: string, hasLoader = false) => ({
  id,
  path,
  parentId: id === "root" ? undefined : "root",
  module: `/${id}.js`,
  hasAction: false,
  hasLoader,
  hasClientAction: false,
  hasClientLoader: false,
  hasClientMiddleware: false,
  hasErrorBoundary: false,
});

type Render = typeof render_html;

const serve = (render: Render, path: string, user_agent: string) =>
  createRequestHandler(
    {
      entry: {
        module: {
          default: (
            request: Request,
            status: number,
            headers: Headers,
            context: EntryContext
          ) => render(request, status, headers, context, 5_000),
        },
      },
      routes: {
        root: { id: "root", path: "", module: { default: Root } },
        page: {
          id: "page",
          parentId: "root",
          path: "page",
          module: {
            default: Page,
            loader: () => ({
              story: new Promise<string>((r) =>
                setTimeout(() => r("Deferred story"), SETTLE_MS)
              ),
            }),
          },
        },
        "late-throws": {
          id: "late-throws",
          parentId: "root",
          path: "late-throws",
          module: {
            default: LateRecoverable,
            loader: () => ({
              late: new Promise<never>((_, j) =>
                setTimeout(
                  () => j(new Error("late boundary failed")),
                  SETTLE_MS
                )
              ),
            }),
          },
        },
        "shell-throws": {
          id: "shell-throws",
          parentId: "root",
          path: "shell-throws",
          module: { default: ShellThrows },
        },
        recoverable: {
          id: "recoverable",
          parentId: "root",
          path: "recoverable",
          module: { default: Recoverable },
        },
      },
      assets: {
        entry: { imports: [], module: "/entry.client.js" },
        routes: {
          root: asset("root", ""),
          page: asset("page", "page", true),
          "shell-throws": asset("shell-throws", "shell-throws"),
          recoverable: asset("recoverable", "recoverable"),
          "late-throws": asset("late-throws", "late-throws", true),
        },
        url: "/manifest.js",
        version: "test",
      },
      publicPath: "/",
      assetsBuildDirectory: "build",
      future: {},
      ssr: true,
      isSpaMode: false,
      prerender: [],
      routeDiscovery: { mode: "initial", manifestPath: "/__manifest" },
    } as unknown as ServerBuild,
    "production"
  )(
    new Request(`https://www.better.giving${path}`, {
      headers: { "user-agent": user_agent },
    })
  );

describe("document render", () => {
  const render = render_html;
  test("a browser gets the document with its deferred data", async () => {
    const res = await serve(render, "/page", BROWSER);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html");
    expect(await res.text()).toContain("Deferred story");
  });

  test("a bot gets the finished document with no fallback", async () => {
    const html = await (await serve(render, "/page", BOT)).text();
    expect(html).toContain("<p>Deferred story</p>");
    expect(html).not.toContain("Loading story");
  });

  test("a shell error answers 500", async () => {
    const res = await serve(render, "/shell-throws", BROWSER);
    expect(res.status).toBe(500);
    expect(res.headers.get("content-type")).toBe("text/html");
  });

  test("an error inside a boundary before the shell marks the document 500, unreported", async () => {
    vi.mocked(report_error).mockClear();
    const res = await serve(render, "/recoverable", BOT);
    expect(res.status).toBe(500);
    expect(await res.text()).toContain("Outside the boundary");
    expect(report_error).not.toHaveBeenCalled();
  });

  test("an error inside a boundary after the shell is reported", async () => {
    vi.mocked(report_error).mockClear();
    const res = await serve(render, "/late-throws", BROWSER);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Outside the boundary");
    expect(report_error).toHaveBeenCalledWith(
      expect.objectContaining({ message: "late boundary failed" })
    );
  });

  const serve_failing_root = (sentry_config: ISentryConfig) =>
    createRequestHandler(
      {
        entry: {
          module: {
            default: (
              request: Request,
              status: number,
              headers: Headers,
              context: EntryContext
            ) =>
              render(request, status, headers, context, 5_000, sentry_config),
            handleError: () => {},
          },
        },
        routes: {
          root: {
            id: "root",
            path: "",
            module: {
              Layout,
              loader: () => {
                throw new Error("root loader failed");
              },
              default: () => h("div", null, "ok"),
              ErrorBoundary: () => h("main", null, "Something went wrong"),
            },
          },
        },
        assets: {
          entry: { imports: [], module: "/entry.client.js" },
          routes: {
            root: {
              ...asset("root", "", true),
              hasErrorBoundary: true,
            },
          },
          url: "/manifest.js",
          version: "test",
        },
        publicPath: "/",
        assetsBuildDirectory: "build",
        future: {},
        ssr: true,
        isSpaMode: false,
        prerender: [],
        routeDiscovery: { mode: "initial", manifestPath: "/__manifest" },
      } as unknown as ServerBuild,
      "production"
    )(
      new Request("https://www.better.giving/", {
        headers: { "user-agent": BOT },
      })
    );

  test("emits sentry meta tags on a 500 error document when the root loader throws", async () => {
    const configured = await serve_failing_root({
      dsn: "https://key@bugsink.test/1",
      environment: "production",
    });
    expect(configured.status).toBe(500);
    const configured_html = await configured.text();
    expect(configured_html).toContain("Something went wrong");
    expect(configured_html).toContain(
      '<meta name="sentry-dsn" content="https://key@bugsink.test/1"/>'
    );
    expect(configured_html).toContain(
      '<meta name="sentry-environment" content="production"/>'
    );
  });

  test("omits sentry meta tags on a 500 error document when sentry is unconfigured", async () => {
    const unconfigured = await serve_failing_root({
      dsn: null,
      environment: "staging",
    });
    expect(unconfigured.status).toBe(500);
    const unconfigured_html = await unconfigured.text();
    expect(unconfigured_html).not.toContain('name="sentry-dsn"');
    expect(unconfigured_html).not.toContain('name="sentry-environment"');
  });
});
