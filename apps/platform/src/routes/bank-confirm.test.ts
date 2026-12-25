import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  createMemoryRouter,
  createRequestHandler,
  type EntryContext,
  RouterProvider,
  type ServerBuild,
  useActionData,
  useLoaderData,
} from "react-router";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { ConfirmPage } from "$/banking/confirm-request";

// the confirm rules are `__tests__/bank-request-confirm.test.ts`'s; this covers
// the route
const read = vi.hoisted(() => vi.fn());
const confirm = vi.hoisted(() => vi.fn());
vi.mock("$/banking/confirm-request", () => ({
  read_confirm_page: read,
  confirm_bank_request: confirm,
}));
vi.mock("$/pg/db", () => ({ db: {} }));

import * as route from "./bank-confirm";

const TOKEN = "A".repeat(43);
const URL_OF = `https://bg.test/bank-confirm?token=${TOKEN}`;

const shown = { npo_name: "Bright Path Trust", account: "EUR account" };
const READY: ConfirmPage = { state: "ready", ...shown };

/** the route behind the framework's own request handler; the entry answers
 * with the data the document would have rendered */
const build = {
  entry: {
    module: {
      default: (
        _req: Request,
        status: number,
        headers: Headers,
        { staticHandlerContext: ctx }: EntryContext
      ) =>
        Response.json(ctx.actionData?.bank ?? ctx.loaderData?.bank ?? null, {
          status,
          headers,
        }),
    },
  },
  routes: {
    bank: { id: "bank", path: "bank-confirm", module: route, children: [] },
  },
  assets: { routes: {}, entry: {}, url: "", version: "" },
  publicPath: "/",
  assetsBuildDirectory: "build",
  future: {},
  ssr: true,
  isSpaMode: false,
  prerender: [],
  routeDiscovery: { mode: "initial", manifestPath: "/__manifest" },
} as unknown as ServerBuild;

const serve = (init?: RequestInit) =>
  createRequestHandler(build, "test")(new Request(URL_OF, init));

const private_headers = (res: Response) => {
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(res.headers.get("referrer-policy")).toBe("strict-origin");
  expect(res.headers.get("x-robots-tag")).toBe("noindex");
};

/** the view inside a data router, as `Form` needs one */
const html_of = (page: ConfirmPage, at = "/b") => {
  const router = createMemoryRouter(
    [
      {
        id: "bank",
        path: "/b",
        Component: () => createElement(route.ConfirmView, { page }),
      },
    ],
    { initialEntries: [at], hydrationData: { loaderData: { bank: null } } }
  );
  return renderToStaticMarkup(createElement(RouterProvider, { router }))
    .replaceAll("&#x27;", "'")
    .replaceAll("&quot;", '"');
};

/** the route's own page, seeded with what the loader and the post answered */
const route_html = (loaded: ConfirmPage, answered: ConfirmPage) => {
  function Page() {
    return createElement(route.default as any, {
      loaderData: useLoaderData(),
      actionData: useActionData(),
    });
  }
  const router = createMemoryRouter(
    [{ id: "bank", path: "/b", loader: () => loaded, Component: Page }],
    {
      initialEntries: ["/b"],
      hydrationData: {
        loaderData: { bank: loaded },
        actionData: { bank: answered },
      },
    }
  );
  return renderToStaticMarkup(createElement(RouterProvider, { router }))
    .replaceAll("&#x27;", "'")
    .replaceAll("&quot;", '"');
};

beforeEach(() => {
  read.mockReset();
  confirm.mockReset();
});

describe("/bank-confirm", () => {
  test("opening the link only reads the request: a mail scanner confirms nothing", async () => {
    read.mockResolvedValue({ page: READY, status: 200 });

    const res = await serve();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(READY);
    expect(read).toHaveBeenCalledWith(expect.anything(), TOKEN);
    expect(confirm).not.toHaveBeenCalled();
    private_headers(res);
  });

  test("the form's post confirms, and answers with the page's state and status", async () => {
    confirm.mockResolvedValue({
      page: { state: "refused", ...shown, message: "Max 10" },
      status: 409,
    });
    read.mockResolvedValue({ page: READY, status: 200 });

    const res = await serve({ method: "POST", body: new FormData() });

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      state: "refused",
      ...shown,
      message: "Max 10",
    });
    expect(confirm).toHaveBeenCalledWith(expect.anything(), TOKEN);
    private_headers(res);
  });

  test("a form post from the page itself, before hydration, reaches the action", async () => {
    const page: ConfirmPage = { state: "confirmed", ...shown };
    confirm.mockResolvedValue({ page, status: 200 });
    read.mockResolvedValue({ page, status: 200 });

    const res = await serve({
      method: "POST",
      body: new FormData(),
      headers: { origin: "https://bg.test" },
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(page);
    expect(confirm).toHaveBeenCalledWith(expect.anything(), TOKEN);
  });

  // what a browser sends for that post under `no-referrer`
  test("a post with a null origin is refused and confirms nothing", async () => {
    const res = await serve({
      method: "POST",
      body: new FormData(),
      headers: { origin: "null" },
    });

    expect(res.status).toBe(400);
    expect(confirm).not.toHaveBeenCalled();
  });

  test("a gone link is a 404 that still carries the private headers", async () => {
    read.mockResolvedValue({ page: { state: "gone" }, status: 404 });

    const res = await serve();

    expect(res.status).toBe(404);
    private_headers(res);
  });
});

describe("the page", () => {
  test("a live request shows the account and a single post form that keeps the link's token", () => {
    const html = html_of(READY, `/b?token=${TOKEN}`);

    expect(html).toContain("Add EUR account as a payout account");
    expect(html).toContain("Bright Path Trust");
    const forms = html.match(/<form[^>]*>/g) ?? [];
    expect(forms).toHaveLength(1);
    expect(forms[0]).toContain('method="post"');
    // without it every Confirm answers "gone"
    expect(forms[0]).toContain(`action="/b?token=${TOKEN}"`);
    expect(html).toContain('type="submit"');
  });

  test.each([
    [
      {
        state: "refused",
        ...shown,
        message: "You can have up to 10 bank accounts.",
      },
      "You can have up to 10 bank accounts.",
    ],
    [{ state: "gone" }, "This link can't be used"],
  ] as [ConfirmPage, string][])(
    "after the post, the route shows the post's answer (%o), not the loaded form",
    (answer, text) => {
      // a refused or lapsed answer is a 4xx, after which the loader doesn't
      // re-run; for a refused request it would still read "ready"
      const html = route_html(READY, answer);

      expect(html).toContain(text);
      expect(html).not.toContain("<form");
    }
  );

  test.each([
    [{ state: "gone" }, "This link can't be used"],
    [{ state: "confirmed", ...shown }, "Request confirmed"],
  ] as [ConfirmPage, string][])(
    "the %o state reads as such, with no form",
    (page, text) => {
      const html = html_of(page);

      expect(html).toContain(text);
      expect(html).not.toContain("<form");
    }
  );
});
