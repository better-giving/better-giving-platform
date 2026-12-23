// the worker entry (`worker.entrypoint` in cloudflare.config.ts).
import { withSentry } from "@sentry/cloudflare";
import { createRequestHandler, RouterContextProvider } from "react-router";
import type { IWorkerCtx, IWorkerEnv } from "$/cloudflare";
// a missing one of these secrets stops the worker as it starts, not at its
// first page. nothing here uses their values, so a build keeps this import only
// because core's package.json lists the file in `sideEffects`
import "$/env-site";
import { sentry_options } from "$/errors/sentry";
import { with_db_scope } from "$/pg/db";
import { with_security_headers } from "$/security-headers";
import { with_worker_cache } from "./cache";
import { cloudflare_context } from "./cloudflare-context";
import type { IQueueBatch } from "./queue";
import {
  check_rate_limit,
  type IRateLimitCtx,
  type IRateLimitEnv,
} from "./rate-limit";

// a Durable Object class is found by its export from the entry; its
// declaration is in cloudflare.config.ts
export { RateLimitWindow } from "./rate-limit-window";

const server_build = () => import("virtual:react-router/server-build");
const handler = createRequestHandler(server_build, import.meta.env.MODE);

function dispatch_router(request: Request, env: IWorkerEnv, ctx: IWorkerCtx) {
  const context = new RouterContextProvider();
  context.set(cloudflare_context, { env, ctx });
  // a pool of its own: workerd hangs a request that reuses another's socket
  return with_db_scope(ctx, () => handler(request, context));
}

const app = withSentry(sentry_options, {
  fetch(request: Request, env: IWorkerEnv, ctx: IWorkerCtx) {
    return dispatch_router(request, env, ctx);
  },
  // Loading the job handlers at startup pulls in payment and email clients
  // before the Worker receives its first event.
  async scheduled(
    controller: { cron: string; scheduledTime?: number },
    _env: IWorkerEnv,
    ctx: IWorkerCtx
  ) {
    const { run_scheduled } = await import("./scheduled");
    return run_scheduled(controller.cron, ctx, controller.scheduledTime);
  },
  async queue(batch: IQueueBatch, _env: IWorkerEnv, ctx: IWorkerCtx) {
    const { run_queue } = await import("./queue");
    return run_queue(batch, ctx);
  },
});

export default {
  async fetch(request: Request, env: IWorkerEnv, ctx: IWorkerCtx) {
    // before the route handler, and before the build is loaded
    // IWorkerEnv and IWorkerCtx do not declare the limiter's bindings or
    // exports ($/cloudflare.ts); the limiter reads its own optional ones
    const limited = await check_rate_limit(
      request,
      env as IWorkerEnv & IRateLimitEnv,
      ctx as IRateLimitCtx
    );
    if (limited) return with_security_headers(request, limited);
    return with_worker_cache(request, ctx, async () => {
      // entry.server's setup_sentry, which runs when the build is first imported,
      // is what sentry_options reads, and withSentry reads it before the handler
      // (the scheduled handler below too)
      await server_build();
      const response = await app.fetch(request, env, ctx);
      return with_security_headers(request, response);
    });
  },
  async scheduled(
    controller: { cron: string; scheduledTime?: number },
    env: IWorkerEnv,
    ctx: IWorkerCtx
  ) {
    await server_build();
    return app.scheduled(controller, env, ctx);
  },
  async queue(batch: IQueueBatch, env: IWorkerEnv, ctx: IWorkerCtx) {
    await server_build();
    return app.queue(batch, env, ctx);
  },
};
