// the document render on workerd: web streams, so neither node:stream nor
// @react-router/node reaches the worker bundle.
import { isbot } from "isbot";
import { renderToReadableStream } from "react-dom/server";
import { type EntryContext, ServerRouter } from "react-router";
import {
  type ISentryConfig,
  SentryConfigContext,
} from "#/errors/sentry-config";
import { report_error } from "@/errors/report";

export async function render_html(
  request: Request,
  response_status_code: number,
  response_headers: Headers,
  router_context: EntryContext,
  stream_timeout: number,
  sentry_config?: ISentryConfig
): Promise<Response> {
  let shell_rendered = false;
  const user_agent = request.headers.get("user-agent");
  // a shell error rejects here and reaches rr's handleError
  const stream = await renderToReadableStream(
    <SentryConfigContext value={sentry_config ?? null}>
      <ServerRouter context={router_context} url={request.url} />
    </SentryConfigContext>,
    {
      signal: AbortSignal.timeout(stream_timeout + 1000),
      onError(error: unknown) {
        response_status_code = 500;
        if (shell_rendered) report_error(error);
      },
    }
  );
  shell_rendered = true;

  // bots and spa mode get the whole document
  if ((user_agent && isbot(user_agent)) || router_context.isSpaMode) {
    await stream.allReady;
  }

  response_headers.set("content-type", "text/html");
  return new Response(stream, {
    headers: response_headers,
    status: response_status_code,
  });
}
