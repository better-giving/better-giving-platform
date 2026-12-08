// the cloudflare target's worker entry (`main` in wrangler.jsonc). the vercel
// target never builds it: vercelPreset supplies that server's handler.
import { createRequestHandler, RouterContextProvider } from "react-router";
import {
  cloudflare_context,
  type IWorkerCtx,
  type IWorkerEnv,
} from "$/cloudflare";

const handler = createRequestHandler(
  () => import("virtual:react-router/server-build"),
  import.meta.env.MODE
);

export default {
  fetch(request: Request, env: IWorkerEnv, ctx: IWorkerCtx) {
    // v8_middleware makes the load context a RouterContextProvider
    const context = new RouterContextProvider(
      new Map([[cloudflare_context, { env, ctx }]])
    );
    return handler(request, context);
  },
};
