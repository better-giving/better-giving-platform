import { report_error } from "@/errors/report";
import { hosted_endpoint_types } from "$/hosting/endpoint-types";
import { stripe } from "$/kit/stripe";
import { refresh_open_coins } from "$/open-coins";
import { balance_events } from "$/partner/balance-events";
import { refresh_availability, sweep_events } from "$/partner/deliver";
import { push_events } from "$/partner/events";
import { reconcile_events } from "$/partner/reconcile";
import { retry_stops } from "$/partner/recurring-stop";
import { wallet_hosts_tick } from "$/partner/wallet-hosts";
import { db } from "$/pg/db";

/**
 * the partner sweep: an ended recurring gift whose processor has not yet
 * confirmed its stop is stopped again (none starts past `STOP_BUDGET_MS`, so
 * the event sweep keeps its own `SWEEP_BUDGET_MS`), wallet hosts are settled
 * on Stripe (the registry's writer every tick, its full-list sweep once a
 * day), the coins NOWPayments takes are read again, availability is read for
 * every tenant, so a rail or coin that changed with no page view still writes
 * its event, events a failed write lost are rebuilt from the money state (and
 * crypto deposits past `valid_until` expire), hosted sites' endpoints take any
 * event type added since they were made, savings and investments changes and
 * the Fund's daily price are told, then every event whose push is due goes out
 * again. the retries for a down site are this tick; the pull covers whatever it
 * hasn't reached.
 *
 * run by the worker's cron trigger (`workers/scheduled.ts`). false when a pass
 * failed.
 */
export async function partner_events_tick(): Promise<boolean> {
  // a pass that throws is reported and the rest still run, so one failing
  // processor never holds back the events; the tick then fails and runs again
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
  // ahead of availability too: a coin switched off leaves this tick's body
  await pass("open coins", () => refresh_open_coins(db));
  await pass("availability", () => refresh_availability(db));
  await pass("reconcile", () => reconcile_events(db));
  // ahead of the balance pass, so a hosted site's endpoint takes its events
  // in the same tick
  await pass("hosted endpoint types", () => hosted_endpoint_types(db));
  await pass("balance", async () => push_events(await balance_events(db)));
  await pass("sweep", () => sweep_events(db));
  return !failed;
}
