import { Nowpayments } from "@/nowpayments";
import { worker_bindings } from "../cloudflare";
import { nowpayments } from "../env";

export const np = new Nowpayments({
  apiToken: nowpayments.api_key,
  baseUrl: nowpayments.api_url,
  // nowpayments refuses requests sent from a Worker, so a deployed worker sends
  // them through the relay it binds (apps/nowpayments-relay) and a worker
  // missing that binding fails loudly instead of calling nowpayments directly
  // and reading every refusal as the coin's. outside a worker (tests, node
  // scripts) there are no bindings and the call goes direct
  fetch: (req) => {
    const bindings = worker_bindings();
    if (!bindings) return globalThis.fetch(req);
    if (!bindings.NOWPAYMENTS_RELAY) {
      throw new Error("NOWPAYMENTS_RELAY binding is not set on this worker");
    }
    return bindings.NOWPAYMENTS_RELAY.fetch(req);
  },
});
