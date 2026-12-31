import { Nowpayments } from "@/nowpayments";
import { worker_bindings } from "../cloudflare";
import { nowpayments } from "../env";

export const np = new Nowpayments({
  apiToken: nowpayments.api_key,
  baseUrl: nowpayments.api_url,
  // nowpayments refuses requests sent from a Worker, so a worker sends them
  // through the relay it binds (apps/nowpayments-relay), whose own host, not
  // this client's base url host, decides where they go. bindings with
  // anything in them but no relay are a worker missing its relay: that fails
  // loudly instead of calling nowpayments directly and reading every refusal
  // as the coin's. no bindings (node scripts) or empty ones (tests, whose
  // workers mock binds nothing) call direct
  fetch: (req) => {
    const bindings = worker_bindings();
    if (bindings?.NOWPAYMENTS_RELAY) {
      return bindings.NOWPAYMENTS_RELAY.fetch(req);
    }
    if (bindings && Object.keys(bindings).length > 0) {
      throw new Error("NOWPAYMENTS_RELAY binding is not set on this worker");
    }
    return globalThis.fetch(req);
  },
});
