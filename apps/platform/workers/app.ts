// the worker entry (`worker.entrypoint` in cloudflare.config.ts).
import { AsyncLocalStorage } from "node:async_hooks";
import { withSentry } from "@sentry/cloudflare";
import { WorkerEntrypoint } from "cloudflare:workers";
import { createRequestHandler, RouterContextProvider } from "react-router";
import { sentry_options } from "#/errors/sentry.server";
import {
  cloudflare_context,
  type IWorkerCtx,
  type IWorkerEnv,
  partner_internal_npo_context,
} from "$/cloudflare";
import { with_db_scope } from "$/pg/db";
import { with_worker_cache } from "./cache";
import type { IQueueBatch } from "./queue";
import {
  check_rate_limit,
  type IRateLimitCtx,
  type IRateLimitEnv,
} from "./rate-limit";
import { with_security_headers } from "./security-headers";

// a Durable Object class is found by its export from the entry; its
// declaration is in cloudflare.config.ts
export { RateLimitWindow } from "./rate-limit-window";

const PARTNER_PATH_PREFIX = "/api/partner/v1/";

const server_build = () => import("virtual:react-router/server-build");
const handler = createRequestHandler(server_build, import.meta.env.MODE);

function dispatch_router(
  request: Request,
  env: IWorkerEnv,
  ctx: IWorkerCtx,
  partner_npo_id?: number
) {
  const context = new RouterContextProvider();
  context.set(cloudflare_context, { env, ctx });
  if (partner_npo_id !== undefined) {
    context.set(partner_internal_npo_context, partner_npo_id);
  }
  // a pool of its own: workerd hangs a request that reuses another's socket
  return with_db_scope(ctx, () => handler(request, context));
}

const partner_npo_als = new AsyncLocalStorage<number>();

// Hoisted once at module scope so `@sentry/cloudflare`'s `withSentry` does not
// re-install its global AsyncLocalStorage context strategy per RPC call (which
// breaks scope isolation for concurrent requests).
const partner_app = withSentry(sentry_options, {
  fetch(request: Request, env: IWorkerEnv, ctx: IWorkerCtx) {
    return dispatch_router(request, env, ctx, partner_npo_als.getStore());
  },
});

/** Service Binding entrypoint for hosted tenants' Partner API requests
 * (`TenantPartner` in `hosting-dispatcher` and `hosting-platform`). authenticates
 * `npoId` via an unforgeable RouterContextProvider entry instead of a bearer
 * key, and refuses any path outside `/api/partner/v1/`. */
export class PartnerInternal extends WorkerEntrypoint<IWorkerEnv> {
  async fetchForNpo(npoId: number, request: Request): Promise<Response> {
    if (!Number.isInteger(npoId) || npoId <= 0) {
      return new Response(null, { status: 403 });
    }
    const url = new URL(request.url);
    if (
      !url.pathname.startsWith(PARTNER_PATH_PREFIX) ||
      url.pathname.endsWith(".data")
    ) {
      return new Response(null, { status: 404 });
    }
    await server_build();
    return partner_npo_als.run(npoId, () =>
      partner_app.fetch(request, this.env, this.ctx)
    );
  }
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
    // exports (cloudflare.ts); the limiter reads its own optional ones
    const limited = await check_rate_limit(
      request,
      env as IWorkerEnv & IRateLimitEnv,
      ctx as IRateLimitCtx
    );
    if (limited) return with_security_headers(request, limited);
    return with_worker_cache(request, ctx, async () => {
      // entry.server's Sentry.init, which runs when the build is first imported,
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
