import { createElement as h, Suspense, use } from "react";
import { jsx } from "react/jsx-runtime";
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
import { describe, expect, test, vi } from "vitest";
import { report_error } from "#/errors/report";
import * as node from "./render-html";
import * as workers from "./render-html.workers";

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

type Render = typeof node.render_html;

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
      future: { v8_middleware: true },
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

// the workers render replaces the node one on the cloudflare target, so both
// answer the same requests the same way
describe.each([
  ["node", node.render_html],
  ["workers", workers.render_html],
])("%s document render", (_, render) => {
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
});
