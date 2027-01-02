// the relay's container process: an http server that sends each request on to
// one fixed nowpayments host. the worker starts it with `node -e <this file>`
// (src/relay.ts), so it is plain CommonJS with no dependencies.
//
// it follows no redirect and retries nothing: a repeated POST could create a
// second invoice. nowpayments' status, content type and body come back
// unchanged. it logs nothing, so no key, query string or body is ever written.
const http = require("node:http");
const https = require("node:https");
const { pipeline } = require("node:stream");

// set on every answer the relay makes itself, never on one from nowpayments
const RELAY_ERROR_HEADER = "x-nowpayments-relay-error";
// the request headers nowpayments reads; every other one stays behind
const FORWARDED = ["x-api-key", "content-type"];
// waiting for its turn included. with the 3 s the worker allows for start-up
// (src/relay.ts), under the client's 10 s
const UPSTREAM_TIMEOUT_MS = 6000;
// nowpayments answers 429 to a request that follows another from the same
// address by less than about 150 ms. every request leaves from this one, and a
// single price check sends two at once, so their starts are spaced 350 ms apart
// (calls can still overlap in flight). each opens its own connection, so they
// can arrive closer together than they left: at 250 ms some were still refused
const GAP_MS = 350;
// a longer wait would leave nowpayments too little of the 6 s to answer in
const MAX_WAIT_MS = 3000;

function fail(res, status, message) {
  res.writeHead(status, {
    "content-type": "application/json",
    [RELAY_ERROR_HEADER]: "1",
  });
  res.end(JSON.stringify({ message }));
}

/** @param {URL} upstream the one host every request goes to */
function create(upstream) {
  const client = upstream.protocol === "http:" ? http : https;
  // when the next request may go out
  let next_at = 0;
  return http.createServer((req, res) => {
    // a caller dropping its connection ends this request only, never the
    // process that every other request shares
    req.on("error", () => res.destroy());
    res.on("error", () => {});
    if (req.url === "/_ready") return res.end("ok");
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const wait = Math.max(0, next_at - Date.now());
      if (wait > MAX_WAIT_MS) {
        return fail(res, 503, "relay: too many requests at once");
      }
      next_at = Date.now() + wait + GAP_MS;

      const body = Buffer.concat(chunks);
      const headers = { "user-agent": "bg-nowpayments-relay/1.0" };
      for (const h of FORWARDED)
        if (req.headers[h]) headers[h] = req.headers[h];
      if (req.method === "POST") headers["content-length"] = body.length;

      const send = () => {
        const out = client.request(
          {
            protocol: upstream.protocol,
            hostname: upstream.hostname,
            port: upstream.port || undefined,
            path: req.url,
            method: req.method,
            headers,
            agent: false,
          },
          (up) => {
            const type = up.headers["content-type"];
            res.writeHead(
              up.statusCode ?? 502,
              type ? { "content-type": type } : {}
            );
            // a reply cut short destroys res instead of leaving it open
            pipeline(up, res, () => clearTimeout(timer));
          }
        );
        const timer = setTimeout(
          () => out.destroy(new Error("timeout")),
          UPSTREAM_TIMEOUT_MS - wait
        );
        // the caller left, or the relay's 9 s limit passed (src/relay.ts): stop sending too
        res.on("close", () => {
          if (!res.writableEnded) out.destroy();
        });
        out.on("error", (e) => {
          clearTimeout(timer);
          if (res.destroyed) return;
          if (res.headersSent) return res.destroy();
          fail(
            res,
            e.message === "timeout" ? 504 : 502,
            "relay: NOWPayments unreachable"
          );
        });
        out.end(body);
      };
      const turn = setTimeout(send, wait);
      // the caller left before its turn: never send it
      res.on("close", () => clearTimeout(turn));
    });
  });
}

module.exports = { create };

// the relay sets PORT alongside UPSTREAM (src/relay.ts)
if (process.env.UPSTREAM)
  create(new URL(process.env.UPSTREAM)).listen(
    Number(process.env.PORT ?? 8080)
  );
