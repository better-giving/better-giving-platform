import type { ActionFunction } from "react-router";
import { report_error } from "#/errors/report";
import { verify_qstash } from "$/kit/queue";
import { stripe } from "$/kit/stripe";
import { refresh_availability, sweep_events } from "$/partner/deliver";
import { reconcile_events } from "$/partner/reconcile";
import { retry_stops } from "$/partner/recurring-stop";
import { wallet_hosts_tick } from "$/partner/wallet-hosts";
import { db } from "$/pg/db";

// read statically by vercelPreset, so literals only. 800s is the pro + fluid
// ceiling: the sweep's sends are serial, each failing host costing a timeout
export const config = { maxDuration: 800 };

/**
 * the partner sweep: an ended recurring gift whose processor has not yet
 * confirmed its stop is stopped again (none starts past `STOP_BUDGET_MS`, so
 * the event sweep keeps its own `SWEEP_BUDGET_MS`), wallet hosts are settled
 * on Stripe (the registry's writer every tick, its full-list sweep once a
 * day), availability is read for every tenant, so a rail or coin that changed
 * with no page view still writes its event, events a failed write lost are
 * rebuilt from the money state (and crypto deposits past `valid_until`
 * expire), then every event whose push is due goes out again. the retries for
 * a down site are this tick; the pull covers whatever it hasn't reached.
 */
export const action: ActionFunction = async ({ request }) => {
  await verify_qstash(request);
  // a pass that throws is reported and the rest still run, so one failing
  // processor never holds back the events; the tick then answers 500 and the
  // queue runs it again
  let failed = false;
  const pass = async (name: string, run: () => Promise<unknown>) => {
    try {
      await run();
    } catch (err) {
      failed = true;
      report_error(err, { where: `partner-events ${name}` });
    }
  };
  // first: each stop left is a donor who may be billed after the site was
  // told the gift ended
  await pass("stops", () => retry_stops(db));
  // ahead of availability, so a wallet row this settles is in this tick's body
  await pass("wallet hosts", () =>
    wallet_hosts_tick(db, stripe.paymentMethodDomains)
  );
  await pass("availability", () => refresh_availability(db));
  await pass("reconcile", () => reconcile_events(db));
  await pass("sweep", () => sweep_events(db));
  return new Response(failed ? "a pass failed" : "ok", {
    status: failed ? 500 : 200,
  });
};
