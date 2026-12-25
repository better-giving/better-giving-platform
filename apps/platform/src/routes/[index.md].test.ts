import { createElement as h } from "react";
import {
  createContext,
  createRequestHandler,
  Outlet,
  RouterContextProvider,
  type ServerBuild,
  useLoaderData,
} from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as entry from "../entry.server";
import * as index_md from "./[index.md]";
import { handle as homepage_handle } from "./_landing._index/route";

const served = vi.hoisted(() => ({ build: {} as object }));
vi.mock("virtual:react-router/server-build", () => ({
  get entry() {
    return (served.build as ServerBuild).entry;
  },
  get routes() {
    return (served.build as ServerBuild).routes;
  },
  get assets() {
    return (served.build as ServerBuild).assets;
  },
  basename: undefined,
  future: {},
  ssr: true,
  // vitest throws on a read of a key the mock leaves out
  unstable_apiOnly: undefined,
  unstable_apiServerOrigin: undefined,
  unstable_getCriticalCss: undefined,
  prerender: [],
  routeDiscovery: { mode: "initial", manifestPath: "/__manifest" },
}));

const ORIGIN = "https://preview.better.giving";
const visitor = createContext<string>();

function Home() {
  return h(
    "main",
    null,
    h("h1", null, "Free fundraising"),
    h("p", null, `Hello ${useLoaderData()}`),
    h("a", { href: "/register" }, "Register")
  );
}

const home = (handle?: object) => ({
  default: Home,
  handle,
  loader: ({ context }: { context: RouterContextProvider }) =>
    context.get(visitor),
});

const manifest = (id: string, path: string, parentId?: string) => ({
  id,
  path,
  parentId,
  module: `/${id}.js`,
  hasAction: false,
  hasLoader: id !== "root",
  hasClientAction: false,
  hasClientLoader: false,
  hasClientMiddleware: false,
  hasErrorBoundary: false,
});

function serve_app(home_module: object) {
  served.build = {
    entry: { module: entry },
    routes: {
      root: {
        id: "root",
        path: "",
        module: {
          default: () => h("html", null, h("body", null, h(Outlet))),
        },
      },
      home: { id: "home", parentId: "root", index: true, module: home_module },
      twin: {
        id: "twin",
        parentId: "root",
        path: "index.md",
        module: index_md,
      },
    },
    assets: {
      entry: { imports: [], module: "/entry.client.js" },
      routes: {
        root: manifest("root", ""),
        home: { ...manifest("home", "", "root"), index: true },
        twin: manifest("twin", "index.md", "root"),
      },
      url: "/manifest.js",
      version: "test",
    },
  };
}

async function get(path: string, accept?: string) {
  const context = new RouterContextProvider();
  context.set(visitor, "from the worker");
  const handler = createRequestHandler(
    () => import("virtual:react-router/server-build"),
    "production"
  );
  return handler(
    new Request(`${ORIGIN}${path}`, { headers: accept ? { accept } : {} }),
    context
  );
}

const network = vi.fn(async () => new Response(null, { status: 522 }));
beforeEach(() => {
  network.mockClear();
  vi.stubGlobal("fetch", network);
});
afterEach(() => vi.unstubAllGlobals());

describe("/index.md", () => {
  test("serves the homepage exactly as its markdown rendering, without a network request", async () => {
    // the real homepage's opt-in: without it there is no markdown to serve
    serve_app(home(homepage_handle));
    const twin = await get("/index.md");
    expect(twin.status).toBe(200);
    expect(twin.headers.get("content-type")).toBe(
      "text/markdown; charset=utf-8"
    );
    expect(twin.headers.get("cache-control")).toBe(
      "public, s-maxage=60, stale-while-revalidate=300"
    );
    expect(twin.headers.get("link")).toBe(`<${ORIGIN}/>; rel="canonical"`);

    const text = await twin.text();
    expect(text).toContain("Hello from the worker");
    expect(text).toContain(`[Register](${ORIGIN}/register)`);
    expect(text).toBe(await (await get("/", "text/markdown")).text());
    expect(network).not.toHaveBeenCalled();
  });

  test("answers 502 when the page did not come back as markdown", async () => {
    serve_app(home());
    expect((await get("/index.md")).status).toBe(502);
  });
});
