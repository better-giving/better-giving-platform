import { Nowpayments } from "@/nowpayments";
import { worker_bindings } from "../cloudflare";
import { nowpayments } from "../env";

export const np = new Nowpayments({
  apiToken: nowpayments.api_key,
  baseUrl: nowpayments.api_url,
  // nowpayments refuses requests sent from a Worker, so a deployed worker sends
  // them through the relay it binds (apps/nowpayments-relay). tests and node
  // scripts bind none and call nowpayments directly
  fetch: (req) =>
    (worker_bindings()?.NOWPAYMENTS_RELAY ?? globalThis).fetch(req),
});
