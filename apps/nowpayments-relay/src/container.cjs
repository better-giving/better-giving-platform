// the relay's container process: an http server that sends each request on to
// one fixed nowpayments host. the worker starts it with `node -e <this file>`
// (src/relay.ts), so it is plain CommonJS with no dependencies.
//
// it follows no redirect and retries nothing: a repeated POST could create a
// second invoice. nowpayments' status, content type and body come back
// unchanged. it logs nothing, so no key, query string or body is ever written.
const http = require("node:http");
const https = require("node:https");

// set on every answer the relay makes itself, never on one from nowpayments
const RELAY_ERROR_HEADER = "x-nowpayments-relay-error";
// the request headers nowpayments reads; every other one stays behind
const FORWARDED = ["x-api-key", "content-type"];
// with the 3 s the worker allows for start-up (src/relay.ts), under the
// client's 10 s
const UPSTREAM_TIMEOUT_MS = 6000;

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
  return http.createServer((req, res) => {
    if (req.url === "/_ready") return res.end("ok");
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const headers = { "user-agent": "bg-nowpayments-relay/1.0" };
      for (const h of FORWARDED)
        if (req.headers[h]) headers[h] = req.headers[h];
      if (req.method === "POST") headers["content-length"] = body.length;
      const out = client.request(
        {
          protocol: upstream.protocol,
          hostname: upstream.hostname,
          port: upstream.port || undefined,
          path: req.url,
          method: req.method,
          headers,
          agent: false,
          timeout: UPSTREAM_TIMEOUT_MS,
        },
        (up) => {
          const type = up.headers["content-type"];
          res.writeHead(
            up.statusCode ?? 502,
            type ? { "content-type": type } : {}
          );
          up.on("end", () => clearTimeout(timer));
          up.pipe(res);
        }
      );
      // the timeout option is socket inactivity; this is the whole request
      const timer = setTimeout(
        () => out.destroy(new Error("timeout")),
        UPSTREAM_TIMEOUT_MS
      );
      out.on("timeout", () => out.destroy(new Error("timeout")));
      // the caller left (its own deadline passed): stop sending too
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
    });
  });
}

module.exports = { create };

if (process.env.UPSTREAM) create(new URL(process.env.UPSTREAM)).listen(8080);
