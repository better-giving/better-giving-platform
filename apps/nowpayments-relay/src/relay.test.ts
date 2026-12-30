import { once } from "node:events";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Nowpayments } from "../../../packages/core/lib/nowpayments/index.ts";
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
    ["GET", "https://relay/v1/payout"],
    ["GET", "https://relay/v1/payment/abc"],
    ["GET", "https://relay/v1/invoice-payment/../payout"],
    ["POST", "https://relay/v1/currencies"],
    ["DELETE", "https://relay/v1/invoice"],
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
});

describe("relay container", () => {
  const servers: Server[] = [];
  afterEach(() => {
    for (const s of servers.splice(0)) s.close();
    vi.restoreAllMocks();
  });
  const listen = async (s: Server) => {
    servers.push(s);
    s.listen(0, "127.0.0.1");
    await once(s, "listening");
    return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  };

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
  });

  it("answers an unreachable nowpayments itself, marked as its own", async () => {
    const closed = createServer();
    const upstream = await listen(closed);
    closed.close();
    servers.splice(servers.indexOf(closed), 1);
    const relay_url = await listen(create(new URL(upstream)));

    const res = await fetch(`${relay_url}/v1/currencies`);

    expect(res.status).toBe(502);
    expect(res.headers.get(RELAY_ERROR_HEADER)).toBe("1");
  });
});
