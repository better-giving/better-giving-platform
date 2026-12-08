// the cloudflare (workerd) document render, swapped in for render-html.tsx
// (WORKERS_SWAPS in vite.config.ts): web streams, so neither node:stream nor
// @react-router/node reaches the worker bundle.
import { isbot } from "isbot";
import { renderToReadableStream } from "react-dom/server";
import { type EntryContext, ServerRouter } from "react-router";
import { report_error } from "#/errors/report";

export async function render_html(
  request: Request,
  response_status_code: number,
  response_headers: Headers,
  router_context: EntryContext,
  stream_timeout: number
): Promise<Response> {
  let shell_rendered = false;
  const user_agent = request.headers.get("user-agent");
  // a shell error rejects here and reaches rr's handleError, as onShellError
  // does on node
  const stream = await renderToReadableStream(
    <ServerRouter context={router_context} url={request.url} />,
    {
      signal: AbortSignal.timeout(stream_timeout + 1000),
      onError(error: unknown) {
        response_status_code = 500;
        if (shell_rendered) report_error(error);
      },
    }
  );
  shell_rendered = true;

  // bots and spa mode get the whole document, as onAllReady does on node
  if ((user_agent && isbot(user_agent)) || router_context.isSpaMode) {
    await stream.allReady;
  }

  response_headers.set("content-type", "text/html");
  return new Response(stream, {
    headers: response_headers,
    status: response_status_code,
  });
}
