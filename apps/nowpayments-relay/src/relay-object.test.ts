import { createHash } from "node:crypto";
import { setTimeout as real_sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type IEnv, Relay } from "./relay.ts";

type IContainer = NonNullable<
  ConstructorParameters<typeof Relay>[0]["container"]
>;

const env: IEnv = {
  UPSTREAM: "https://api-sandbox.nowpayments.io",
  IDLE_MS: "1200000",
};

interface ISent {
  /** which container got it: 0 was already running, 1 is the first started */
  by: number;
  method?: string;
  path: string;
  headers: Record<string, string>;
  body: string;
}

interface IOptions {
  /** a container already running when the test begins */
  running?: { silent?: boolean; labels?: Record<string, string> };
  /** how long a started one takes to listen; Infinity never answers */
  start_ms?: number;
  answer?: (path: string, init?: RequestInit) => Response | Promise<Response>;
  /** if set, `monitor()` rejects with this error after `start()` */
  monitor_error?: Error;
  /** if set, `monitor()` throws synchronously instead of returning a promise */
  monitor_sync_error?: Error;
}

/** `ctx.container` as Cloudflare documents it
 * (developers.cloudflare.com/containers/api/durable-object-container/) */
const fake_container = ({
  running,
  start_ms = 0,
  answer = (path) => Response.json({ path }),
  monitor_error,
  monitor_sync_error,
}: IOptions = {}) => {
  let up = !!running;
  let listens_at = running?.silent ? Number.POSITIVE_INFINITY : 0;
  let labels = running?.labels ?? {};
  const seen = {
    starts: 0,
    calls: 0,
    probes: 0,
    inspects: 0,
    monitors: 0,
    wait_untils: [] as Promise<unknown>[],
    inactivity_timeouts: [] as number[],
    sent: [] as ISent[],
    options: undefined as Parameters<IContainer["start"]>[0] | undefined,
    ports: new Set<number>(),
  };

  const container: IContainer = {
    get running() {
      return up;
    },
    start(options) {
      seen.calls++;
      if (up) throw new Error("already running");
      if (Object.values(options.labels).some((v) => v.length > 64)) {
        throw new Error("label too long");
      }
      up = true;
      seen.starts++;
      labels = options.labels;
      seen.options = options;
      listens_at = Date.now() + start_ms;
    },
    async inspect() {
      seen.inspects++;
      if (!up) return null;
      const started = Date.now() >= listens_at;
      return { image: started ? "cloudflare/debian-trixie" : "", labels };
    },
    async setInactivityTimeout(ms) {
      seen.inactivity_timeouts.push(ms);
    },
    async destroy() {
      up = false;
    },
    monitor() {
      seen.monitors++;
      if (monitor_sync_error) throw monitor_sync_error;
      if (monitor_error) return Promise.reject(monitor_error);
      return new Promise<void>(() => {});
    },
    getTcpPort: (port) => ({
      async fetch(url, init) {
        seen.calls++;
        seen.ports.add(port);
        const { pathname, search } = new URL(url);
        if (pathname === "/_ready") {
          seen.probes++;
        } else {
          seen.sent.push({
            by: seen.starts,
            method: init?.method,
            path: pathname + search,
            headers: Object.fromEntries(new Headers(init?.headers)),
            body: await new Response(init?.body).text(),
          });
        }
        if (up && listens_at === Number.POSITIVE_INFINITY) {
          return new Promise((_, reject) => {
            const signal = init?.signal;
            signal?.addEventListener("abort", () => reject(signal.reason));
          });
        }
        if (!up || Date.now() < listens_at) {
          throw new Error("connection refused");
        }
        if (pathname === "/_ready") return new Response("ok");
        return answer(pathname, init);
      },
    }),
  };
  return {
    container,
    seen,
    exit: () => {
      up = false;
    },
  };
};

type IFake = ReturnType<typeof fake_container>;

const relay_on = (fake: IFake) => {
  // `settle` waits for this object's own first call
  fake.seen.calls = 0;
  return new Relay(
    {
      container: fake.container,
      waitUntil: (p) => {
        fake.seen.wait_untils.push(p);
      },
    },
    env
  );
};

const get = (path: string) => new Request(`https://relay${path}`);
const post = () =>
  new Request("https://relay/v1/invoice", { method: "POST", body: "{}" });

/** waits in real time, with the fake clock stopped */
const until = async (met: () => boolean) => {
  while (!met()) await real_sleep(1);
};

/** runs the fake clock until `work` settles, and says how long it took */
const settle = async <T>(fake: IFake, work: Promise<T>) => {
  const began = Date.now();
  let done = false;
  const result = work
    .then((value) => ({ value, ms: Date.now() - began }))
    .finally(() => {
      done = true;
    });
  // web crypto finishes in real time: the clock moves only once the relay has
  // reached the container
  await until(() => done || fake.seen.calls > 0);
  for (let t = 0; !done && t < 20_000; t += 50) {
    await vi.advanceTimersByTimeAsync(50);
  }
  return result;
};

beforeEach(() => {
  vi.useFakeTimers();
  // node arms `AbortSignal.timeout` on a timer the fake clock can't reach
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const c = new AbortController();
    setTimeout(
      () => c.abort(new DOMException("signal timed out", "TimeoutError")),
      ms
    );
    return c.signal;
  });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("relay durable object", () => {
  it("passes a request to the container and its answer back, both unchanged", async () => {
    const fake = fake_container({
      answer: () =>
        new Response("Not found", {
          status: 404,
          headers: { "content-type": "text/plain" },
        }),
    });

    const { value: res } = await settle(
      fake,
      relay_on(fake).fetch(
        new Request("https://relay/v1/invoice?a=1&b=x%20y", {
          method: "POST",
          headers: { "x-api-key": "key", "content-type": "application/json" },
          body: '{"order_id":"o-1"}',
        })
      )
    );

    expect(fake.seen.sent).toEqual([
      {
        by: 1,
        method: "POST",
        path: "/v1/invoice?a=1&b=x%20y",
        headers: { "x-api-key": "key", "content-type": "application/json" },
        body: '{"order_id":"o-1"}',
      },
    ]);
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toBe("text/plain");
    expect(res.headers.has("x-nowpayments-relay-error")).toBe(false);
    expect(await res.text()).toBe("Not found");
    // what container.cjs needs to run at all: internet access, its upstream
    // and the port it listens on
    expect(fake.seen.options).toMatchObject({
      enableInternet: true,
      env: { UPSTREAM: env.UPSTREAM, PORT: "8080" },
    });
    expect(fake.seen.inactivity_timeouts).toEqual([1_200_000]);
    expect([...fake.seen.ports]).toEqual([8080]);
  });

  // pins what the label covers: an option left out of it is not replaced by
  // the deploy that changes it
  it("labels the container it starts with a digest of its other start options", async () => {
    const fake = fake_container();
    await settle(fake, relay_on(fake).fetch(post()));

    const { labels, ...started_with } = fake.seen.options!;
    expect(labels.script).toBe(
      createHash("sha256").update(JSON.stringify(started_with)).digest("hex")
    );
  });

  it("forwards subsequent requests on the ready fast path without re-booting", async () => {
    const fake = fake_container();
    const relay = relay_on(fake);

    await settle(fake, relay.fetch(get("/v1/currencies")));
    const after_boot = {
      starts: fake.seen.starts,
      probes: fake.seen.probes,
      inspects: fake.seen.inspects,
      timeouts: fake.seen.inactivity_timeouts.length,
    };

    const { value: second } = await settle(
      fake,
      relay.fetch(get("/v1/estimate"))
    );
    const { value: third } = await settle(
      fake,
      relay.fetch(get("/v1/min-amount"))
    );

    expect([second.status, third.status]).toEqual([200, 200]);
    expect(fake.seen.starts).toBe(after_boot.starts);
    expect(fake.seen.probes).toBe(after_boot.probes);
    expect(fake.seen.inspects).toBe(after_boot.inspects);
    expect(fake.seen.inactivity_timeouts).toHaveLength(after_boot.timeouts);
  });

  it("answers a marked 502, sends a POST once, and resets ready when its connection drops", async () => {
    let fail = true;
    const fake = fake_container({
      answer: (path) => {
        if (fail) {
          fail = false;
          throw new Error("connection lost");
        }
        return Response.json({ path });
      },
    });
    const relay = relay_on(fake);

    const { value: res } = await settle(fake, relay.fetch(post()));

    expect(res.status).toBe(502);
    expect(res.headers.get("x-nowpayments-relay-error")).toBe("1");
    expect(fake.seen.sent).toHaveLength(1);

    // a send failure resets ready so the next request re-probes before sending
    const probes_before = fake.seen.probes;
    const { value: recovered } = await settle(
      fake,
      relay.fetch(get("/v1/currencies"))
    );
    expect(recovered.status).toBe(200);
    expect(fake.seen.probes).toBeGreaterThan(probes_before);
  });

  it("keeps the container marked ready when the caller aborts mid-request", async () => {
    const caller = new AbortController();
    let abort_next = false;
    const fake = fake_container({
      answer: (path, init) => {
        if (abort_next) {
          abort_next = false;
          return new Promise((_, reject) => {
            init?.signal?.addEventListener("abort", () =>
              reject(init.signal?.reason)
            );
            caller.abort(new DOMException("caller left", "AbortError"));
          });
        }
        return Response.json({ path });
      },
    });
    const relay = relay_on(fake);
    await settle(fake, relay.fetch(get("/v1/currencies")));
    const probes_after_boot = fake.seen.probes;
    abort_next = true;

    const { value: aborted } = await settle(
      fake,
      relay.fetch(
        new Request("https://relay/v1/estimate", { signal: caller.signal })
      )
    );
    expect(aborted.status).toBe(502);
    expect(aborted.headers.get("x-nowpayments-relay-error")).toBe("1");

    const { value: next } = await settle(
      fake,
      relay.fetch(get("/v1/min-amount"))
    );
    expect(next.status).toBe(200);
    expect(fake.seen.probes).toBe(probes_after_boot);
  });

  it("logs a structured error line via waitUntil when container.monitor() rejects", async () => {
    const err_spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const fake = fake_container({
      monitor_error: Object.assign(new Error("container exited with code 1"), {
        exitCode: 1,
      }),
    });

    const { value: res } = await settle(
      fake,
      relay_on(fake).fetch(get("/v1/currencies"))
    );
    expect(fake.seen.wait_untils).toHaveLength(1);
    await Promise.all(fake.seen.wait_untils);

    expect(res.status).toBe(200);
    expect(err_spy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(err_spy.mock.calls[0]?.[0]))).toEqual({
      event: "container_error",
      exit_code: 1,
      error: "container exited with code 1",
    });
  });

  it("logs and finishes boot if container.monitor() throws synchronously", async () => {
    const err_spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const fake = fake_container({
      monitor_sync_error: new Error("no container active"),
    });

    const { value: res } = await settle(
      fake,
      relay_on(fake).fetch(get("/v1/currencies"))
    );

    expect(res.status).toBe(200);
    expect(fake.seen.inactivity_timeouts).toEqual([1_200_000]);
    expect(err_spy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(err_spy.mock.calls[0]?.[0]))).toEqual({
      event: "container_error",
      error: "no container active",
    });
  });

  it("answers a marked 503 when ctx.container is absent", async () => {
    const relay = new Relay({ waitUntil: () => {} }, env);

    const res = await relay.fetch(get("/v1/currencies"));

    expect(res.status).toBe(503);
    expect(res.headers.get("x-nowpayments-relay-error")).toBe("1");
  });

  it("aborts a hanging container fetch within the 9 s total budget even after a slow boot", async () => {
    const fake = fake_container({
      start_ms: 2500,
      answer: (_path, init) =>
        new Promise((_, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason)
          );
        }),
    });

    const { value: res, ms } = await settle(
      fake,
      relay_on(fake).fetch(get("/v1/currencies"))
    );

    expect(res.status).toBe(502);
    expect(res.headers.get("x-nowpayments-relay-error")).toBe("1");
    expect(ms).toBeLessThanOrEqual(9000);
  });

  it("starts a stopped container once for two requests at once", async () => {
    // over the 1 s a running container gets, so a second boot can't keep it
    const fake = fake_container({ start_ms: 1300 });
    const relay = relay_on(fake);

    const { value } = await settle(
      fake,
      Promise.all([
        relay.fetch(get("/v1/min-amount")),
        relay.fetch(get("/v1/estimate")),
      ])
    );

    expect(await Promise.all(value.map((r) => r.json()))).toEqual([
      { path: "/v1/min-amount" },
      { path: "/v1/estimate" },
    ]);
    expect(fake.seen.starts).toBe(1);
  });

  it("holds a request that arrives while an exited container starts again", async () => {
    const fake = fake_container({ start_ms: 700 });
    const relay = relay_on(fake);
    await settle(fake, relay.fetch(get("/v1/currencies")));
    fake.exit();

    const first = relay.fetch(get("/v1/min-amount"));
    await until(() => fake.seen.starts === 2);
    const second = relay.fetch(get("/v1/estimate"));
    const { value } = await settle(fake, Promise.all([first, second]));

    expect(await Promise.all(value.map((r) => r.json()))).toEqual([
      { path: "/v1/min-amount" },
      { path: "/v1/estimate" },
    ]);
    expect(fake.seen.starts).toBe(2);
  });

  it("replaces a silent container and sends the POST once, inside the start-up budget", async () => {
    const fake = fake_container({ running: { silent: true }, start_ms: 1300 });

    const { value: res, ms } = await settle(fake, relay_on(fake).fetch(post()));

    expect(res.status).toBe(200);
    expect(ms).toBeLessThanOrEqual(3000);
    expect(fake.seen.sent.map((s) => s.by)).toEqual([1]);
  });

  it.each([
    ["a stopped container", undefined],
    ["a silent container", { silent: true }],
  ])(
    "answers a marked 503 within 3 s when %s never comes up",
    async (_, running) => {
      const fake = fake_container({
        running,
        start_ms: Number.POSITIVE_INFINITY,
      });

      const { value: res, ms } = await settle(
        fake,
        relay_on(fake).fetch(post())
      );

      expect(res.status).toBe(503);
      expect(res.headers.get("x-nowpayments-relay-error")).toBe("1");
      expect(ms).toBeLessThanOrEqual(3000);
      expect(fake.seen.sent).toEqual([]);
    }
  );

  it("recovers for the next request after a start that ran out of time", async () => {
    const fake = fake_container({ start_ms: 5000 });
    const relay = relay_on(fake);

    const { value: first } = await settle(
      fake,
      relay.fetch(get("/v1/currencies"))
    );
    await vi.advanceTimersByTimeAsync(2000);
    const { value: second } = await settle(
      fake,
      relay.fetch(get("/v1/currencies"))
    );

    expect([first.status, second.status]).toEqual([503, 200]);
    expect(fake.seen.starts).toBe(1);
  });

  it("replaces a container started with other options before sending the request", async () => {
    const fake = fake_container({
      running: { labels: { script: "0".repeat(64) } },
    });

    const { value: res } = await settle(fake, relay_on(fake).fetch(post()));

    expect(res.status).toBe(200);
    expect(fake.seen.sent.map((s) => s.by)).toEqual([1]);
    expect(fake.seen.monitors).toBe(1);
  });

  it("keeps a container started with the current options when the object restarts", async () => {
    const fake = fake_container();
    await settle(fake, relay_on(fake).fetch(post()));
    expect(fake.seen.monitors).toBe(1);

    const { value: res } = await settle(fake, relay_on(fake).fetch(post()));

    expect(res.status).toBe(200);
    expect(fake.seen.sent.map((s) => s.by)).toEqual([1, 1]);
    // keeping a running container skips monitor() so cron traffic does not pin the DO
    expect(fake.seen.monitors).toBe(1);
  });
});
