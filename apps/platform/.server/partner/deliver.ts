import { and, asc, eq, lt, sql } from "drizzle-orm";
import { report_error } from "#/errors/report";
import type { DbOrTx } from "../pg/queries/helpers";
import {
  partner_webhook_deliveries as deliveries,
  partner_webhook_endpoints as endpoints,
  partner_events,
  partner_tenants,
} from "../pg/schema/partner";
import { push_events, RETAIN_MS } from "./events";
import { readiness } from "./readiness";
import { availability_recover } from "./reconcile";
import {
  type Attempt,
  attempt_delivery,
  expire,
  fan_out,
  fan_out_missing,
  unclaimed,
} from "./webhook-deliveries";
import type { IPostOpts } from "./webhook-send";

export { backoff_s, RETRY_FOR_MS } from "./webhook-deliveries";
export { sign, valid_host } from "./webhook-send";

/** the sweep starts no attempt that could end past this, measured from the
 * sweep's start. the cron route's stop, wallet, availability and reconcile
 * passes run first in the same request, under its `maxDuration`
 * (api.cron.partner-events) */
export const SWEEP_BUDGET_MS = 300_000;
/** an attempt ends within this (`webhook-send.ts`'s timeout) */
const ATTEMPT_TIMEOUT_MS = 10_000;

export interface IDeliverOpts extends IPostOpts {
  /** the host clock: signs `webhook-timestamp` and bounds the sweep's run
   * time. what is due, leased or past retrying is the database's clock:
   * `next_attempt_at` is written with its `now()`, `created_at` with its
   * `clock_timestamp()` */
  now?: () => number;
}

export type Delivery = Attempt | "no_endpoint";

/** one event pushed to each enabled endpoint of its tenant that takes its
 * type, each on its own: one endpoint failing or timing out delays no other.
 * `delivered` only when every attempt made was; `no_endpoint` when none was
 * due and none is waiting. never throws on a delivery problem */
export async function deliver_event(
  db: DbOrTx,
  id: string,
  opts: IDeliverOpts = {}
): Promise<Delivery> {
  await fan_out(db, id);
  const due = await db
    .select({ id: deliveries.id })
    .from(deliveries)
    .innerJoin(endpoints, eq(endpoints.id, deliveries.endpoint_id))
    .where(
      and(
        eq(deliveries.event_id, id),
        // the event's own nonprofit: a handful of endpoints to probe, no table scan
        eq(
          endpoints.npo_id,
          sql<number>`(select npo_id from partner_events where id = ${id})`
        ),
        eq(endpoints.state, "enabled")
      )
    );
  if (due.length === 0) return "no_endpoint";
  const results = await Promise.all(
    due.map((d) => attempt_delivery(db, d.id, opts))
  );
  for (const r of ["failed", "abandoned", "delivered"] as const) {
    if (results.includes(r)) return r;
  }
  return "skipped";
}

/** most deliveries one endpoint gets in a sweep, so an endpoint that is down
 * (its deliveries stay oldest and due) can't fill the whole batch and starve
 * the others */
const PER_ENDPOINT = 10;

/** the retry sweep: drops what the pull no longer keeps, queues events no
 * endpoint has a delivery for, gives up on what is past 72 hours, then sends
 * the deliveries whose next attempt is due, oldest first, at most
 * `PER_ENDPOINT` per endpoint. the cap is applied in the query, before the
 * batch limit, so a down endpoint's backlog can't hide another's retries. an
 * endpoint that fails is not tried again in the same sweep, so one that is
 * down costs the tick one timeout, not one per delivery; its other
 * deliveries stay due. attempts stop starting once `SWEEP_BUDGET_MS` is
 * spent; what is left stays due for the next tick. a delivery under a claim's
 * lease is not given up on, so an attempt in flight records its own result.
 * only an enabled endpoint is sent to */
export async function sweep_events(
  db: DbOrTx,
  opts: IDeliverOpts & { limit?: number } = {}
): Promise<{ tried: number }> {
  await db
    .delete(partner_events)
    .where(
      lt(
        partner_events.created_at,
        sql`now() + make_interval(secs => ${-RETAIN_MS / 1000})`
      )
    );
  await fan_out_missing(db);
  await expire(db);
  const ranked = db
    .select({
      id: deliveries.id,
      due: deliveries.next_attempt_at,
      endpoint_id: deliveries.endpoint_id,
      seq: sql<number>`coalesce(${partner_events.seq}, 0)`.as("seq"),
      rank: sql<number>`row_number() over (partition by ${deliveries.endpoint_id} order by ${deliveries.next_attempt_at}, ${partner_events.seq})`.as(
        "rank"
      ),
    })
    .from(deliveries)
    .innerJoin(endpoints, eq(endpoints.id, deliveries.endpoint_id))
    .leftJoin(partner_events, eq(partner_events.id, deliveries.event_id))
    .where(
      and(
        eq(endpoints.state, "enabled"),
        sql`${deliveries.event_type} = any(${endpoints.event_types})`,
        eq(deliveries.result, "retrying"),
        sql`${deliveries.next_attempt_at} <= now()`,
        unclaimed
      )
    )
    .as("ranked");
  const due = await db
    .select({ id: ranked.id, endpoint_id: ranked.endpoint_id })
    .from(ranked)
    .where(sql`${ranked.rank} <= ${PER_ENDPOINT}`)
    .orderBy(asc(ranked.due), asc(ranked.seq))
    .limit(opts.limit ?? 200);
  const clock = opts.now ?? Date.now;
  const stop_at = clock() + SWEEP_BUDGET_MS - ATTEMPT_TIMEOUT_MS;
  const failed = new Set<string>();
  let tried = 0;
  for (const { id, endpoint_id } of due) {
    if (clock() > stop_at) break;
    if (failed.has(endpoint_id)) continue;
    tried += 1;
    const r = await attempt_delivery(db, id, opts);
    if (r === "failed") failed.add(endpoint_id);
  }
  return { tried };
}

/** reads each tenant's readiness, which writes an `availability.changed`
 * event when the body moved. a rail, interval or coin that changed with no
 * page view is found here */
export async function refresh_availability(db: DbOrTx): Promise<void> {
  const tenants = await db
    .select({ npo_id: partner_tenants.npo_id })
    .from(partner_tenants);
  for (const t of tenants) {
    try {
      const body = await readiness(db, t.npo_id);
      // a revision whose event a failed write lost is written now
      await push_events(await availability_recover(db, t.npo_id, body));
    } catch (err) {
      report_error(err, { where: "partner-availability", npo_id: t.npo_id });
    }
  }
}
