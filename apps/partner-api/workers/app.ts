// the worker entry (`worker.entrypoint` in cloudflare.config.ts).
import { AsyncLocalStorage } from "node:async_hooks";
import { withSentry } from "@sentry/cloudflare";
import { WorkerEntrypoint } from "cloudflare:workers";
import type { IWorkerCtx, IWorkerEnv } from "$/cloudflare";
import { sentry_options } from "$/errors/sentry";
import { with_db_scope } from "$/pg/db";
import { with_security_headers } from "$/security-headers";
import { PARTNER_BASE_PATH, partner_api } from "../src/app";

const npo_als = new AsyncLocalStorage<number>();

// Hoisted once at module scope so `@sentry/cloudflare`'s `withSentry` does not
// re-install its global AsyncLocalStorage context strategy per RPC call (which
// breaks scope isolation for concurrent requests).
const app = withSentry(sentry_options, {
  fetch(request: Request, _env: IWorkerEnv, ctx: IWorkerCtx) {
    // a pool of its own: workerd hangs a request that reuses another's socket
    return with_db_scope(ctx, async () =>
      partner_api.fetch(request, { npo_id: npo_als.getStore() })
    );
  },
});

/** Service Binding entrypoint for hosted tenants' Partner API requests
 * (`TenantPartner` in `hosting-dispatcher` and `hosting-platform`). authenticates
 * `npoId` by an argument only this worker passes (`IPartnerContext`) instead of a
 * bearer key, and refuses any path outside `/api/partner/v1/`. */
export class PartnerInternal extends WorkerEntrypoint<IWorkerEnv> {
  async fetchForNpo(npoId: number, request: Request): Promise<Response> {
    if (!Number.isInteger(npoId) || npoId <= 0) {
      return new Response(null, { status: 403 });
    }
    const url = new URL(request.url);
    if (
      !url.pathname.startsWith(`${PARTNER_BASE_PATH}/`) ||
      url.pathname.endsWith(".data")
    ) {
      return new Response(null, { status: 404 });
    }
    return npo_als.run(npoId, () => app.fetch(request, this.env, this.ctx));
  }
}

export default {
  async fetch(request: Request, env: IWorkerEnv, ctx: IWorkerCtx) {
    return with_security_headers(request, await app.fetch(request, env, ctx));
  },
};
