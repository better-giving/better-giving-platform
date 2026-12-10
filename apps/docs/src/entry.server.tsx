import { isbot } from "isbot";
import { renderToReadableStream } from "react-dom/server";
import type { EntryContext } from "react-router";
import { ServerRouter } from "react-router";

// Workers has no Node streams, so the default node entry can't run here:
// render to a web ReadableStream instead.
export default async function handleRequest(
  request: Request,
  status: number,
  headers: Headers,
  ctx: EntryContext
) {
  let code = status;
  const body = await renderToReadableStream(
    <ServerRouter context={ctx} url={request.url} />,
    {
      signal: request.signal,
      onError(error) {
        code = 500;
        console.error(error);
      },
    }
  );
  // crawlers get the whole document, so nothing streams in after the head.
  if (isbot(request.headers.get("user-agent") || "")) await body.allReady;
  headers.set("Content-Type", "text/html");
  return new Response(body, { headers, status: code });
}
