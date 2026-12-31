import { once } from "node:events";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { format } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  Nowpayments,
  NowpaymentsRelayError,
} from "../../../packages/core/lib/nowpayments/index.ts";
import relay, { type IEnv, RELAY_ERROR_HEADER } from "./relay.ts";

const { create } = createRequire(import.meta.url)("./container.cjs") as {
  create(upstream: URL): Server;
};

const env: IEnv = {
  UPSTREAM: "https://api-sandbox.nowpayments.io",
  IDLE_MS: "1",
};

/** the worker with its Durable Object replaced by one that answers 200 */
const worker = () => {
  const seen: string[] = [];
  const ctx = {
    exports: {
      Relay: {
        getByName: () => ({
          fetch: async (req: Request) => {
            seen.push(`${req.method} ${new URL(req.url).pathname}`);
            return new Response("{}");
          },
        }),
      },
    },
  };
  return {
    seen,
    fetch: (req: Request) => relay.fetch(req, env, ctx),
  };
};

describe("relay worker", () => {
  it("lets through every request the nowpayments client sends", async () => {
    const w = worker();
    const client = new Nowpayments({
      baseUrl: "https://relay/v1",
      apiToken: "key",
      fetch: w.fetch,
    });
    const order = {
      price_amount: 10,
      price_currency: "usd",
      pay_currency: "btc",
      ipn_callback_url: "https://x/api/nowpayments-webhook",
      order_id: "o-1",
      order_description: "d",
    };
    // the stub's empty answers fail the client's parsing; only the routing
    // is under test
    await Promise.allSettled([
      client.currencies(),
      client.estimate("btc"),
      client.min_amount("btc"),
      client.invoice(order),
      client.payment_invoice({ ...order, iid: 1 } as never),
      client.find_payment(5_123),
    ]);

    expect(w.seen.sort()).toEqual([
      "GET /v1/currencies",
      "GET /v1/estimate",
      "GET /v1/min-amount",
      "GET /v1/payment/5123",
      "POST /v1/invoice",
      "POST /v1/invoice-payment",
    ]);
  });

  it.each([
    ["GET", "https://relay/v1/status"],
    ["GET", "https://relay/v1/payment/abc"],
    ["GET", "https://relay/v1/payment/"],
    ["GET", "https://relay/v1/payment/1/x"],
    ["POST", "https://relay/v1/currencies"],
  ])(
    "answers %s %s itself, marked as its own, without forwarding it",
    async (method, url) => {
      const w = worker();
      const res = await w.fetch(new Request(url, { method }));

      expect(res.status).toBe(404);
      expect(res.headers.get(RELAY_ERROR_HEADER)).toBe("1");
      expect(w.seen).toEqual([]);
    }
  );

  it("marks its own refusal so the client doesn't read it as nowpayments'", async () => {
    const client = new Nowpayments({
      baseUrl: "https://relay/v1",
      apiToken: "key",
      fetch: worker().fetch,
    });

    // unmarked, this 404 would read as "no such payment" and resolve null
    await expect(client.find_payment(-1)).rejects.toBeInstanceOf(
      NowpaymentsRelayError
    );
  });

  it("logs a forwarded request's method and path, never its key, query or body", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await worker().fetch(
      new Request("https://relay/v1/invoice?note=query-secret", {
        method: "POST",
        headers: { "x-api-key": "key-secret" },
        body: '{"order_description":"body-secret"}',
      })
    );

    // formatted as console prints it, so a logged object's fields show
    const logged = log.mock.calls.map((args) => format(...args)).join("\n");
    expect(logged).toContain("POST");
    expect(logged).toContain("/v1/invoice");
    expect(logged).not.toContain("key-secret");
    expect(logged).not.toContain("query-secret");
    expect(logged).not.toContain("body-secret");
  });
});

describe("relay container", () => {
  const servers: Server[] = [];
  afterEach(() => {
    for (const s of servers.splice(0)) s.close();
  });
  const listen = async (s: Server) => {
    servers.push(s);
    s.listen(0, "127.0.0.1");
    await once(s, "listening");
    return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  };

  it("answers the readiness probe the relay starts it with", async () => {
    const relay_url = await listen(create(new URL("http://127.0.0.1:1")));

    const res = await fetch(`${relay_url}/_ready`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
  });

  it("passes nowpayments' answer back unchanged and sends only the key, type, query and body", async () => {
    const got: { url?: string; headers?: IncomingHttpHeaders; body: string[] } =
      { body: [] };
    const upstream = await listen(
      createServer((req, res) => {
        got.url = req.url;
        got.headers = req.headers;
        req.on("data", (c) => got.body.push(String(c)));
        req.on("end", () => {
          res.writeHead(404, { "content-type": "text/plain", "x-other": "1" });
          res.end("Not found");
        });
      })
    );
    const relay_url = await listen(create(new URL(upstream)));

    const res = await fetch(`${relay_url}/v1/invoice?a=1`, {
      method: "POST",
      headers: {
        "x-api-key": "key",
        "content-type": "application/json",
        cookie: "c=1",
      },
      body: '{"order_id":"o-1"}',
    });

    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toBe("text/plain");
    expect(res.headers.has(RELAY_ERROR_HEADER)).toBe(false);
    expect(res.headers.has("x-other")).toBe(false);
    expect(await res.text()).toBe("Not found");
    expect(got.url).toBe("/v1/invoice?a=1");
    expect(got.body.join("")).toBe('{"order_id":"o-1"}');
    expect(got.headers?.["x-api-key"]).toBe("key");
    expect(got.headers?.["content-type"]).toBe("application/json");
    expect(got.headers?.cookie).toBeUndefined();
  });

  it("sends a failed POST once and follows no redirect", async () => {
    let calls = 0;
    const upstream = await listen(
      createServer((req, res) => {
        calls++;
        req.resume();
        req.on("end", () => {
          // nowpayments may have acted on it, then the connection drops
          if (req.url === "/v1/invoice-payment") return res.socket?.destroy();
          res.writeHead(req.method === "POST" ? 500 : 302, {
            location: "https://elsewhere.example/",
          });
          res.end();
        });
      })
    );
    const relay_url = await listen(create(new URL(upstream)));

    const post = await fetch(`${relay_url}/v1/invoice`, {
      method: "POST",
      body: "{}",
    });
    expect(post.status).toBe(500);
    expect(calls).toBe(1);

    const get = await fetch(`${relay_url}/v1/currencies`, {
      redirect: "manual",
    });
    expect(get.status).toBe(302);
    expect(calls).toBe(2);

    const dropped = await fetch(`${relay_url}/v1/invoice-payment`, {
      method: "POST",
      body: "{}",
    });
    expect(dropped.status).toBe(502);
    expect(dropped.headers.get(RELAY_ERROR_HEADER)).toBe("1");
    expect(calls).toBe(3);
  });

  it("ends a request whose reply is cut short instead of leaving it waiting", async () => {
    const upstream = await listen(
      createServer((_req, res) => {
        res.writeHead(200, {
          "content-type": "application/json",
          "content-length": "100",
        });
        res.write('{"partial":');
        // the connection drops before the promised body arrives
        setTimeout(() => res.socket?.destroy(), 50);
      })
    );
    const relay_url = await listen(create(new URL(upstream)));

    const started = performance.now();
    const res = await fetch(`${relay_url}/v1/currencies`);
    await expect(res.text()).rejects.toThrow();
    // well inside the relay's six-second limit for an answer
    expect(performance.now() - started).toBeLessThan(3000);
  });

  it("spaces out requests that arrive together, so nowpayments' limit refuses none", async () => {
    const arrived: number[] = [];
    const upstream = await listen(
      createServer((_req, res) => {
        arrived.push(performance.now());
        res.end("{}");
      })
    );
    const relay_url = await listen(create(new URL(upstream)));

    const all = await Promise.all(
      ["min-amount", "estimate", "currencies"].map((p) =>
        fetch(`${relay_url}/v1/${p}`)
      )
    );

    expect(all.map((r) => r.status)).toEqual([200, 200, 200]);
    // nowpayments took requests 200 ms apart and refused them at 100 ms
    expect(arrived[1] - arrived[0]).toBeGreaterThan(180);
    expect(arrived[2] - arrived[1]).toBeGreaterThan(180);
  });

  it("answers a request itself, marked and unsent, when too many wait ahead of it", async () => {
    let sent = 0;
    const upstream = await listen(
      createServer((_req, res) => {
        sent++;
        res.end("{}");
      })
    );
    const relay_url = await listen(create(new URL(upstream)));
    const left = new AbortController();

    const all = Array.from({ length: 20 }, () =>
      fetch(`${relay_url}/v1/invoice`, {
        method: "POST",
        body: "{}",
        signal: left.signal,
      })
    );
    const refused = await Promise.any(
      all.map(async (r) => {
        const res = await r;
        if (res.status === 200) throw new Error("sent on");
        return res;
      })
    );
    left.abort();
    await Promise.allSettled(all);

    expect(refused.status).toBe(503);
    expect(refused.headers.get(RELAY_ERROR_HEADER)).toBe("1");
    expect(sent).toBeLessThan(5);
  });
});
