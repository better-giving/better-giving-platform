import { Nowpayments } from "@/nowpayments";
import { worker_bindings } from "../cloudflare";
import { nowpayments } from "../env";

export const np = new Nowpayments({
  apiToken: nowpayments.api_key,
  baseUrl: nowpayments.api_url,
  // nowpayments refuses requests sent from a Worker, so a worker sends them
  // through the relay it binds (apps/nowpayments-relay). every worker here
  // binds HYPERDRIVE, so bindings with it but no relay are a worker missing
  // its relay: that fails loudly instead of calling nowpayments directly and
  // reading every refusal as the coin's. with neither (node scripts, tests,
  // whose workers mock binds nothing) the call goes direct
  fetch: (req) => {
    const bindings = worker_bindings();
    if (bindings?.NOWPAYMENTS_RELAY) {
      return bindings.NOWPAYMENTS_RELAY.fetch(req);
    }
    if (bindings?.HYPERDRIVE) {
      throw new Error("NOWPAYMENTS_RELAY binding is not set on this worker");
    }
    return globalThis.fetch(req);
  },
});
