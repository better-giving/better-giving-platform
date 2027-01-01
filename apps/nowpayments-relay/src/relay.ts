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
const INSTANCE = "lite";
const PORT = 8080;
// everything before the request is sent on. with the container's 6 s upstream
// wait (src/container.cjs), under the client's 10 s
const START_TIMEOUT_MS = 3000;
// the part of it a container that was already running gets to answer in
const RUNNING_TIMEOUT_MS = 1000;
// boot and the container call together, inside the client's 10 s
const REQUEST_TIMEOUT_MS = 9000;

/** `work`'s result, or an error once `deadline` passes */
const within = async <T>(deadline: number, work: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("container not ready")),
      Math.max(0, deadline - Date.now())
    );
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
};

/** everything a container is started with but its labels */
const start_options = (upstream: string) => ({
  image: IMAGE,
  instance: INSTANCE,
  enableInternet: true,
  env: { UPSTREAM: upstream, PORT: String(PORT) },
  entrypoint: ["node", "-e", SERVER],
});

/** names the start options, so a deploy that changes any of them replaces
 * the running container. sha-256 hex is 64 characters, the most a container
 * label holds */
const script_id = async (upstream: string) => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(start_options(upstream)))
  );
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0")
  ).join("");
};

const log_container_error = (err: unknown) => {
  const exit_code =
    typeof err === "object" &&
    err !== null &&
    "exitCode" in err &&
    typeof err.exitCode === "number"
      ? err.exitCode
      : undefined;
  console.error(
    JSON.stringify({
      event: "container_error",
      ...(exit_code !== undefined ? { exit_code } : {}),
      error: err instanceof Error ? err.message : String(err),
    })
  );
};

export class Relay extends DurableObject<IEnv> {
  private ready = false;
  private starting: Promise<void> | null = null;
  private readonly script = script_id(this.env.UPSTREAM);

  private container() {
    const c = this.ctx.container;
    if (!c) throw new Error("container binding missing");
    return c;
  }

  /** watches a newly started container for start failures or early crashes.
   * attached only on start (not when keeping an already-running container),
   * because a pending monitor() pins the Durable Object in memory for up to
   * 15 minutes and would keep it pinned across periodic cron traffic */
  private watch_container(c: ReturnType<Relay["container"]>) {
    try {
      this.ctx.waitUntil(c.monitor().catch(log_container_error));
    } catch (err) {
      log_container_error(err);
    }
  }

  private start_container(script: string) {
    const c = this.container();
    // `running` turns true before the new process listens
    this.ready = false;
    c.start({
      ...start_options(this.env.UPSTREAM),
      labels: { script },
    });
    this.watch_container(c);
  }

  /** true once the container process answers, false at the deadline */
  private async probe(deadline: number): Promise<boolean> {
    const left = () => deadline - Date.now();
    while (left() > 0) {
      try {
        const r = await this.container()
          .getTcpPort(PORT)
          .fetch("http://relay/_ready", {
            signal: AbortSignal.timeout(Math.min(1000, left())),
          });
        await r.text();
        if (r.ok) return true;
      } catch {
        // not listening yet
      }
      const pause = Math.min(100, left());
      if (pause > 0) await new Promise((done) => setTimeout(done, pause));
    }
    return false;
  }

  /** whether the running container was started with the options this version
   * starts one with (start_options) */
  private async is_current(script: string, deadline: number) {
    const info = await within(deadline, this.container().inspect());
    if (!info) return false;
    return info.labels.script === script;
  }

  private async boot() {
    const c = this.container();
    const began = Date.now();
    const deadline = began + START_TIMEOUT_MS;
    const script = await within(deadline, this.script);

    // a running container outlives a deploy and keeps the script it was
    // started with. asked once it answers, since it has started by then
    const keep =
      c.running &&
      (await this.probe(began + RUNNING_TIMEOUT_MS)) &&
      (await this.is_current(script, deadline));
    if (!keep) {
      // silent (hung, or still starting) or started with other options. the
      // request that got here has not been sent on, so no POST repeats, but
      // one the old container is still answering is cut off
      if (c.running) await within(deadline, c.destroy());
      this.start_container(script);
    }
    await within(deadline, c.setInactivityTimeout(Number(this.env.IDLE_MS)));
    if (!keep && !(await this.probe(deadline))) {
      throw new Error("container not ready");
    }
    this.ready = true;
  }

  async fetch(request: Request): Promise<Response> {
    const began = Date.now();
    const { pathname, search } = new URL(request.url);
    const headers = new Headers();
    for (const h of ["x-api-key", "content-type"]) {
      const v = request.headers.get(h);
      if (v !== null) headers.set(h, v);
    }
    const body =
      request.method === "POST" ? await request.arrayBuffer() : undefined;
    try {
      const c = this.container();
      if (!c.running || !this.ready) {
        this.starting ??= this.boot().finally(() => {
          this.starting = null;
        });
        await this.starting;
      }
    } catch {
      return relay_error(503, "relay: not ready");
    }
    try {
      return await this.container()
        .getTcpPort(PORT)
        .fetch(`http://relay${pathname}${search}`, {
          method: request.method,
          headers,
          body,
          // the caller leaving ends the call, and so does what's left of the
          // request's 9 s after boot: the container's own 6 s limit normally
          // ends it before that
          signal: AbortSignal.any([
            request.signal,
            AbortSignal.timeout(
              Math.max(0, REQUEST_TIMEOUT_MS - (Date.now() - began))
            ),
          ]),
        });
    } catch {
      if (!request.signal.aborted) this.ready = false;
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
