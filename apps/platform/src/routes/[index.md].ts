import {
  createRequestHandler,
  type LoaderFunctionArgs,
  type RouterContextProvider,
} from "react-router";

/** the homepage as markdown: the same page, rendered by the `Accept:
 * text/markdown` path in entry.server, so the twin cannot drift from it.
 * the app answers itself in process: a worker that fetches its own hostname
 * gets a 522 from cloudflare */
export async function loader({ url, context }: LoaderFunctionArgs) {
  const render = createRequestHandler(
    () => import("virtual:react-router/server-build"),
    import.meta.env.MODE
  );
  const page = await render(
    new Request(new URL("/", url.origin), {
      headers: { accept: "text/markdown" },
    }),
    context as RouterContextProvider
  );
  const type = page.headers.get("content-type") ?? "";
  if (!page.ok || !type.startsWith("text/markdown")) {
    return new Response("The markdown version is unavailable.\n", {
      status: 502,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  return new Response(await page.text(), {
    headers: {
      "content-type": "text/markdown; charset=utf-8",
      "cache-control": "public, s-maxage=60, stale-while-revalidate=300",
      link: `<${url.origin}/>; rel="canonical"`,
    },
  });
}
