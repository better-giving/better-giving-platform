// the nowpayments relay (apps/nowpayments-relay/cloudflare.config.ts).
// nowpayments refuses requests sent from a Worker and answers the same ones
// from a Container, so the stage's workers send theirs here by Service Binding
// and a container sends them on. it has no public address.
//
// the worker checks each request against the routes our client uses and passes
// the rest to one Durable Object, which starts the container and forwards to
// it. nothing here logs a key, a query string or a body.
import { DurableObject } from "cloudflare:workers";
import SERVER from "./container.cjs?raw";

export interface IEnv {
  /** the one nowpayments origin this relay sends to, from its config */
  UPSTREAM: string;
  /** how long the container may sit idle before it stops, in ms */
  IDLE_MS: string;
}

interface ICtx {
  exports: {
    Relay: {
      getByName(name: string): { fetch(req: Request): Promise<Response> };
    };
  };
}

/** set on every answer the relay makes itself; nowpayments' answers pass
 * through without it. the client reads it (packages/core/lib/nowpayments) so
 * a relay failure is never taken for nowpayments refusing a coin */
export const RELAY_ERROR_HEADER = "x-nowpayments-relay-error";

/** the nowpayments requests packages/core/lib/nowpayments sends */
const ROUTES: [method: string, path: RegExp][] = [
  ["GET", /^\/v1\/(currencies|estimate|min-amount)$/],
  ["GET", /^\/v1\/payment\/\d+$/],
  ["POST", /^\/v1\/(invoice|invoice-payment)$/],
];

export const is_allowed = (method: string, path: string) =>
  ROUTES.some(([m, p]) => m === method && p.test(path));

const relay_error = (status: number, message: string) =>
  Response.json(
    { message },
    { status, headers: { [RELAY_ERROR_HEADER]: "1" } }
  );

// the image Cloudflare provides with node 24, so no image is built or pushed
const IMAGE = "cloudflare/debian-trixie";
const PORT = 8080;
// with the container's 6 s upstream wait, under the client's 10 s
const START_TIMEOUT_MS = 3000;

export class Relay extends DurableObject<IEnv> {
  private ready = false;
  private starting: Promise<void> | null = null;

  private start_container() {
    this.ctx.container.start({
      image: IMAGE,
      instance: "lite",
      enableInternet: true,
      env: { UPSTREAM: this.env.UPSTREAM },
      entrypoint: ["node", "-e", SERVER],
    });
  }

  /** true once the container process answers, false at the deadline */
  private async probe(): Promise<boolean> {
    const c = this.ctx.container;
    const deadline = Date.now() + START_TIMEOUT_MS;
    for (;;) {
      try {
        const r = await c
          .getTcpPort(PORT)
          .fetch("http://relay/_ready", { signal: AbortSignal.timeout(1000) });
        await r.text();
        if (r.ok) return true;
      } catch {
        // not listening yet
      }
      if (Date.now() > deadline) return false;
      await new Promise((done) => setTimeout(done, 100));
    }
  }

  private async boot() {
    const c = this.ctx.container;
    // a container already running when boot starts, whose process never
    // answers, is wedged: starting it again is the only way back. this
    // happens before any request reaches nowpayments, so no POST repeats
    const wedged = c.running;
    if (!c.running) this.start_container();
    await c.setInactivityTimeout(Number(this.env.IDLE_MS));
    if (!(await this.probe())) {
      if (!wedged) throw new Error("container not ready");
      await c.destroy();
      this.start_container();
      if (!(await this.probe())) throw new Error("container not ready");
    }
    this.ready = true;
  }

  async fetch(request: Request): Promise<Response> {
    const { pathname, search } = new URL(request.url);
    const headers = new Headers();
    for (const h of ["x-api-key", "content-type"]) {
      const v = request.headers.get(h);
      if (v !== null) headers.set(h, v);
    }
    const body =
      request.method === "POST" ? await request.arrayBuffer() : undefined;
    try {
      if (!this.ctx.container.running || !this.ready) {
        this.starting ??= this.boot().finally(() => {
          this.starting = null;
        });
        await this.starting;
      }
    } catch {
      return relay_error(503, "relay: not ready");
    }
    try {
      return await this.ctx.container
        .getTcpPort(PORT)
        .fetch(`http://relay${pathname}${search}`, {
          method: request.method,
          headers,
          body,
          // the caller's own deadline: when it gives up, stop sending too
          signal: request.signal,
        });
    } catch {
      this.ready = false;
      return relay_error(502, "relay: container unreachable");
    }
  }
}

export default {
  async fetch(request: Request, _env: IEnv, ctx: ICtx): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (!is_allowed(request.method, pathname)) {
      return relay_error(404, "relay: no such route");
    }
    const began = Date.now();
    const res = await ctx.exports.Relay.getByName("relay")
      .fetch(request)
      // every answer the relay makes itself carries the header, this one too
      .catch(() => relay_error(502, "relay: container unreachable"));
    // the path only: the query can carry amounts and the body a donor's order
    console.log(
      JSON.stringify({
        method: request.method,
        path: pathname,
        status: res.status,
        ms: Date.now() - began,
      })
    );
    return res;
  },
};
