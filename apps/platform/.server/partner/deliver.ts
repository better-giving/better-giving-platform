import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import { and, asc, eq, isNull, lt, lte, or, sql } from "drizzle-orm";
import { report_error } from "#/errors/report";
import type { DbOrTx } from "../pg/queries/helpers";
import { partner_events, partner_tenants } from "../pg/schema/partner";
import { push_events, RETAIN_MS } from "./events";
import { event_secrets_get } from "./keys";
import { readiness } from "./readiness";
import { availability_recover } from "./reconcile";

/** a failed push is retried this long, from the event's `created_at` (the
 * moment it was written, under the tenant lock) */
export const RETRY_FOR_MS = 72 * 60 * 60 * 1000;
const ATTEMPT_TIMEOUT_MS = 10_000;
/** the sweep starts no attempt that could end past this, measured from the
 * sweep's start. the cron route's stop, wallet, availability and reconcile
 * passes run first in the same request, under its `maxDuration`
 * (api.cron.partner-events) */
export const SWEEP_BUDGET_MS = 300_000;
/** a claimed attempt that never recorded its result is retaken after this */
const LEASE_MS = 2 * 60 * 1000;
const PATH = "/api/sponsor/events";

/** a public hostname and nothing else: the host is staff-set data, and it is
 * the only part of the url that varies, so it must not name this machine or a
 * private network */
export function valid_host(host: string): boolean {
  if (host !== host.toLowerCase() || host.length > 253) return false;
  if (isIP(host) !== 0 || host.includes(":")) return false;
  if (!/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(host)) {
    return false;
  }
  return !/(^|\.)(localhost|local|internal|localdomain|lan|home|corp)$/.test(
    host
  );
}

/** Standard Webhooks: each secret signs `id.timestamp.body` with HMAC-SHA256
 * over the key bytes after the `whsec_` prefix. more than one secret (a
 * rotation) sends more than one signature, space-separated */
export function sign(
  secrets: string[],
  id: string,
  timestamp_s: number,
  body: string
): string {
  return secrets
    .map((s) => {
      const key = Buffer.from(s.replace(/^whsec_/, ""), "base64");
      const mac = createHmac("sha256", key)
        .update(`${id}.${timestamp_s}.${body}`, "utf8")
        .digest("base64");
      return `v1,${mac}`;
    })
    .join(" ");
}

/** seconds to wait after the nth failed attempt: 30s doubling to an hour */
export const backoff_s = (attempts: number): number =>
  Math.min(30 * 2 ** Math.max(attempts - 1, 0), 3600);

export interface IDeliverOpts {
  fetcher?: typeof fetch;
  /** the host clock: signs `webhook-timestamp` and bounds the sweep's run
   * time. what is due, leased or past
   * retrying is the database's clock: `next_attempt_at` is written with its
   * `now()`, `created_at` with its `clock_timestamp()` */
  now?: () => number;
}

export type Delivery =
  | "delivered"
  | "failed"
  | "abandoned"
  | "no_host"
  | "skipped";

const db_now_plus = (ms: number) =>
  sql`now() + make_interval(secs => ${ms / 1000})`;

/** one push attempt of one event, claimed first so a push and the sweep never
 * send it at once. the event is signed afresh (its id is the stable
 * `webhook-id`; the timestamp is this attempt's). any answer but 204 is a
 * failure retried with backoff until 72 hours after `created_at`. never throws
 * on a delivery problem */
export async function deliver_event(
  db: DbOrTx,
  id: string,
  opts: IDeliverOpts = {}
): Promise<Delivery> {
  const fetcher = opts.fetcher ?? fetch;
  const [row] = await db
    .update(partner_events)
    .set({ next_attempt_at: db_now_plus(LEASE_MS) })
    .where(
      and(
        eq(partner_events.id, id),
        isNull(partner_events.delivered_at),
        isNull(partner_events.abandoned_at),
        lte(partner_events.next_attempt_at, sql`now()`)
      )
    )
    .returning({
      id: partner_events.id,
      npo_id: partner_events.npo_id,
      seq: partner_events.seq,
      type: partner_events.type,
      created_at: partner_events.created_at,
      data: partner_events.data,
      attempts: partner_events.attempts,
      last_status: partner_events.last_status,
      past_retry: sql<boolean>`${partner_events.created_at} < ${db_now_plus(-RETRY_FOR_MS)}`,
    });
  if (!row) return "skipped";

  const [tenant] = await db
    .select({ host: partner_tenants.event_host })
    .from(partner_tenants)
    .where(eq(partner_tenants.npo_id, row.npo_id));
  if (!tenant?.host || !valid_host(tenant.host)) {
    // nothing to push to: the site pulls
    await db
      .update(partner_events)
      .set({ next_attempt_at: null })
      .where(eq(partner_events.id, id));
    return "no_host";
  }

  if (row.past_retry) {
    await db
      .update(partner_events)
      .set({ abandoned_at: sql`now()`, next_attempt_at: null })
      .where(eq(partner_events.id, id));
    report_error(new Error("partner event push gave up after 72 hours"), {
      where: "partner-event",
      event_id: id,
      npo_id: row.npo_id,
      type: row.type,
      last_status: row.last_status,
    });
    return "abandoned";
  }

  const secrets = await event_secrets_get(db, row.npo_id);
  const body = JSON.stringify({
    id: row.id,
    seq: row.seq,
    type: row.type,
    created_at: new Date(row.created_at).toISOString(),
    data: row.data,
  });
  const ts = Math.floor((opts.now?.() ?? Date.now()) / 1000);
  let status: number | null = null;
  try {
    const res = await fetcher(`https://${tenant.host}${PATH}`, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS),
      headers: {
        "content-type": "application/json",
        "webhook-id": row.id,
        "webhook-timestamp": String(ts),
        "webhook-signature": sign(secrets, row.id, ts, body),
      },
      body,
    });
    status = res.status;
    // the answer's body is never read: release the connection
    await res.body?.cancel().catch(() => {});
  } catch {
    status = null;
  }

  if (status === 204) {
    await db
      .update(partner_events)
      .set({
        delivered_at: sql`now()`,
        next_attempt_at: null,
        last_status: 204,
        attempts: sql`${partner_events.attempts} + 1`,
      })
      .where(eq(partner_events.id, id));
    return "delivered";
  }
  const attempts = row.attempts + 1;
  await db
    .update(partner_events)
    .set({
      attempts,
      last_status: status,
      next_attempt_at: db_now_plus(backoff_s(attempts) * 1000),
    })
    .where(eq(partner_events.id, id));
  return "failed";
}

/** most events one site gets in a sweep, so a site that is down (its events
 * stay oldest and due) can't fill the whole batch and starve the others */
const PER_SITE = 10;

/** the retry sweep: drops what the pull no longer keeps, gives up on what is
 * past 72 hours, then pushes the events whose next attempt is due, oldest
 * first, at most `PER_SITE` per site. the per-site cap is applied in the query,
 * before the batch limit, so a down site's backlog can't hide another's
 * retries. a host that fails is not tried again in the same sweep, so one site
 * that is down costs the tick one timeout, not one per event; its other
 * events stay due. attempts stop starting once `SWEEP_BUDGET_MS` is spent;
 * what is left stays due for the next tick. an event under a claim's lease is
 * not given up on, so an attempt in flight records its own result. giving up
 * is alerted only for a site that has a host: one without is pull-only, and
 * nothing of it failed */
export async function sweep_events(
  db: DbOrTx,
  opts: IDeliverOpts & { limit?: number } = {}
): Promise<{ tried: number }> {
  await db
    .delete(partner_events)
    .where(lt(partner_events.created_at, db_now_plus(-RETAIN_MS)));
  const gave_up = await db
    .update(partner_events)
    .set({ abandoned_at: sql`now()`, next_attempt_at: null })
    .where(
      and(
        isNull(partner_events.delivered_at),
        isNull(partner_events.abandoned_at),
        lt(partner_events.created_at, db_now_plus(-RETRY_FOR_MS)),
        or(
          isNull(partner_events.next_attempt_at),
          lte(partner_events.next_attempt_at, sql`now()`)
        )
      )
    )
    .returning({
      id: partner_events.id,
      npo_id: partner_events.npo_id,
      type: partner_events.type,
      last_status: partner_events.last_status,
      // written out: a column in `returning` prints unqualified, which would
      // bind to the inner table
      host: sql<
        string | null
      >`(select t.event_host from partner_tenants t where t.npo_id = partner_events.npo_id)`,
    });
  for (const g of gave_up) {
    if (!g.host) continue;
    report_error(new Error("partner event push gave up after 72 hours"), {
      where: "partner-event",
      event_id: g.id,
      npo_id: g.npo_id,
      type: g.type,
      last_status: g.last_status,
    });
  }
  const ranked = db
    .select({
      id: partner_events.id,
      due: partner_events.next_attempt_at,
      host: partner_tenants.event_host,
      rank: sql<number>`row_number() over (partition by ${partner_events.npo_id} order by ${partner_events.next_attempt_at}, ${partner_events.seq})`.as(
        "rank"
      ),
    })
    .from(partner_events)
    .leftJoin(
      partner_tenants,
      eq(partner_tenants.npo_id, partner_events.npo_id)
    )
    .where(
      and(
        isNull(partner_events.delivered_at),
        isNull(partner_events.abandoned_at),
        lte(partner_events.next_attempt_at, sql`now()`)
      )
    )
    .as("ranked");
  const due = await db
    .select({ id: ranked.id, host: ranked.host })
    .from(ranked)
    .where(lte(ranked.rank, PER_SITE))
    .orderBy(asc(ranked.due))
    .limit(opts.limit ?? 50);
  const clock = opts.now ?? Date.now;
  const stop_at = clock() + SWEEP_BUDGET_MS - ATTEMPT_TIMEOUT_MS;
  const failed_hosts = new Set<string>();
  let tried = 0;
  for (const { id, host } of due) {
    if (clock() > stop_at) break;
    if (host && failed_hosts.has(host)) continue;
    tried += 1;
    const r = await deliver_event(db, id, opts);
    if (r === "failed" && host) failed_hosts.add(host);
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
