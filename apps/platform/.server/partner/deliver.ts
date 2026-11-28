import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import { and, asc, eq, isNull, lt, lte, sql } from "drizzle-orm";
import { report_error } from "#/errors/report";
import type { DbOrTx } from "../pg/queries/helpers";
import { partner_events, partner_tenants } from "../pg/schema/partner";
import { RETAIN_MS } from "./events";
import { event_secrets_get } from "./keys";
import { readiness } from "./readiness";

/** a failed push is retried this long, from the event's commit */
export const RETRY_FOR_MS = 72 * 60 * 60 * 1000;
const ATTEMPT_TIMEOUT_MS = 10_000;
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
  now?: () => number;
}

export type Delivery =
  | "delivered"
  | "failed"
  | "abandoned"
  | "no_host"
  | "skipped";

/** one push attempt of one event, claimed first so a push and the sweep never
 * send it at once. the event is signed afresh (its id is the stable
 * `webhook-id`; the timestamp is this attempt's). any answer but 204 is a
 * failure retried with backoff until 72 hours after the commit. never throws
 * on a delivery problem */
export async function deliver_event(
  db: DbOrTx,
  id: string,
  opts: IDeliverOpts = {}
): Promise<Delivery> {
  const now = opts.now?.() ?? Date.now();
  const fetcher = opts.fetcher ?? fetch;
  const [row] = await db
    .update(partner_events)
    .set({ next_attempt_at: new Date(now + LEASE_MS).toISOString() })
    .where(
      and(
        eq(partner_events.id, id),
        isNull(partner_events.delivered_at),
        isNull(partner_events.abandoned_at),
        lte(partner_events.next_attempt_at, new Date(now).toISOString())
      )
    )
    .returning();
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

  if (now - Date.parse(row.created_at) > RETRY_FOR_MS) {
    await db
      .update(partner_events)
      .set({ abandoned_at: new Date(now).toISOString(), next_attempt_at: null })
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
  const ts = Math.floor(now / 1000);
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
  } catch {
    status = null;
  }

  if (status === 204) {
    await db
      .update(partner_events)
      .set({
        delivered_at: new Date(now).toISOString(),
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
      next_attempt_at: new Date(now + backoff_s(attempts) * 1000).toISOString(),
    })
    .where(eq(partner_events.id, id));
  return "failed";
}

/** the retry sweep: pushes every event whose next attempt is due, oldest
 * first, then drops what the pull no longer keeps */
export async function sweep_events(
  db: DbOrTx,
  opts: IDeliverOpts & { limit?: number } = {}
): Promise<{ tried: number }> {
  const now = opts.now?.() ?? Date.now();
  const due = await db
    .select({ id: partner_events.id })
    .from(partner_events)
    .where(
      and(
        isNull(partner_events.delivered_at),
        isNull(partner_events.abandoned_at),
        lte(partner_events.next_attempt_at, new Date(now).toISOString())
      )
    )
    .orderBy(asc(partner_events.next_attempt_at))
    .limit(opts.limit ?? 50);
  for (const { id } of due) await deliver_event(db, id, opts);
  await db
    .delete(partner_events)
    .where(
      lt(partner_events.created_at, new Date(now - RETAIN_MS).toISOString())
    );
  return { tried: due.length };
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
      await readiness(db, t.npo_id);
    } catch (err) {
      report_error(err, { where: "partner-availability", npo_id: t.npo_id });
    }
  }
}
