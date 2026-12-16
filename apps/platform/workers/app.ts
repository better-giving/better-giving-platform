// the worker entry (`worker.entrypoint` in cloudflare.config.ts).
import { withSentry } from "@sentry/cloudflare";
import { createRequestHandler, RouterContextProvider } from "react-router";
import { sentry_options } from "#/errors/sentry.server";
import {
  cloudflare_context,
  type IWorkerCtx,
  type IWorkerEnv,
} from "$/cloudflare";
import { with_db_scope } from "$/pg/db";
import { type IQueueBatch, run_queue } from "./queue";
import {
  check_rate_limit,
  type IRateLimitCtx,
  type IRateLimitEnv,
} from "./rate-limit";
import { run_scheduled } from "./scheduled";

// a Durable Object class is found by its export from the entry; its
// declaration is in cloudflare.config.ts
export { RateLimitWindow } from "./rate-limit-window";

const server_build = () => import("virtual:react-router/server-build");
const handler = createRequestHandler(server_build, import.meta.env.MODE);

const app = withSentry(sentry_options, {
  fetch(request: Request, env: IWorkerEnv, ctx: IWorkerCtx) {
    // the load context is a RouterContextProvider
    const context = new RouterContextProvider(
      new Map([[cloudflare_context, { env, ctx }]])
    );
    // a pool of its own: workerd hangs a request that reuses another's socket
    return with_db_scope(ctx, () => handler(request, context));
  },
  scheduled(
    controller: { cron: string; scheduledTime?: number },
    _env: IWorkerEnv,
    ctx: IWorkerCtx
  ) {
    return run_scheduled(
      controller.cron,
      ctx,
      process.env.CRON_JOBS,
      controller.scheduledTime
    );
  },
  queue(batch: IQueueBatch, _env: IWorkerEnv, ctx: IWorkerCtx) {
    return run_queue(batch, ctx);
  },
});

export default {
  async fetch(request: Request, env: IWorkerEnv, ctx: IWorkerCtx) {
    // before the route handler, and before the build is loaded
    // IWorkerEnv and IWorkerCtx do not declare the limiter's bindings or
    // exports (cloudflare.ts); the limiter reads its own optional ones
    const limited = await check_rate_limit(
      request,
      env as IWorkerEnv & IRateLimitEnv,
      ctx as IRateLimitCtx
    );
    if (limited) return limited;
    // entry.server's Sentry.init, which runs when the build is first imported,
    // is what sentry_options reads, and withSentry reads it before the handler
    // (the scheduled handler below too)
    await server_build();
    return app.fetch(request, env, ctx);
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
