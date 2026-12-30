import { setTimeout as real_sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type IEnv, RELAY_ERROR_HEADER, Relay } from "./relay.ts";

type IContainer = ConstructorParameters<typeof Relay>[0]["container"];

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
  answer?: (path: string) => Response;
}

/** `ctx.container` as Cloudflare documents it
 * (developers.cloudflare.com/containers/api/durable-object-container/) */
const fake_container = ({
  running,
  start_ms = 0,
  answer = (path) => Response.json({ path }),
}: IOptions = {}) => {
  let up = !!running;
  let listens_at = running?.silent ? Number.POSITIVE_INFINITY : 0;
  let labels = running?.labels ?? {};
  const seen = {
    starts: 0,
    calls: 0,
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
      if (!up) return null;
      const started = Date.now() >= listens_at;
      return { image: started ? "cloudflare/debian-trixie" : "", labels };
    },
    async setInactivityTimeout() {},
    async destroy() {
      up = false;
    },
    getTcpPort: (port) => ({
      async fetch(url, init) {
        seen.calls++;
        seen.ports.add(port);
        const { pathname, search } = new URL(url);
        if (pathname !== "/_ready") {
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
        return answer(pathname);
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
  return new Relay({ container: fake.container }, env);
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
    expect(res.headers.has(RELAY_ERROR_HEADER)).toBe(false);
    expect(await res.text()).toBe("Not found");
    // what container.cjs needs to run at all: internet access, its upstream
    // and the port it listens on
    expect(fake.seen.options).toMatchObject({
      enableInternet: true,
      env: { UPSTREAM: env.UPSTREAM },
    });
    expect([...fake.seen.ports]).toEqual([8080]);
  });

  it("answers a marked 502 and sends a POST once when its connection drops", async () => {
    const fake = fake_container({
      answer: () => {
        throw new Error("connection lost");
      },
    });

    const { value: res } = await settle(fake, relay_on(fake).fetch(post()));

    expect(res.status).toBe(502);
    expect(res.headers.get(RELAY_ERROR_HEADER)).toBe("1");
    expect(fake.seen.sent).toHaveLength(1);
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
      expect(res.headers.get(RELAY_ERROR_HEADER)).toBe("1");
      expect(ms).toBeLessThanOrEqual(3000);
      expect(fake.seen.sent).toEqual([]);
    }
  );

  it("replaces a container running an older script before sending the request", async () => {
    const fake = fake_container({
      running: { labels: { script: "0".repeat(64) } },
    });

    const { value: res } = await settle(fake, relay_on(fake).fetch(post()));

    expect(res.status).toBe(200);
    expect(fake.seen.sent.map((s) => s.by)).toEqual([1]);
  });

  it("keeps a container running the current script when the object restarts", async () => {
    const fake = fake_container();
    await settle(fake, relay_on(fake).fetch(post()));

    const { value: res } = await settle(fake, relay_on(fake).fetch(post()));

    expect(res.status).toBe(200);
    expect(fake.seen.sent.map((s) => s.by)).toEqual([1, 1]);
  });
});
