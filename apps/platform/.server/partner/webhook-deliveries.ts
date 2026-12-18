import { and, eq, lte, sql } from "drizzle-orm";
import { report_error } from "#/errors/report";
import { tenant_ingress_binding } from "../hosting/ingress";
import { site_host } from "../hosting/label";
import { get_site } from "../hosting/registry";
import { is_foreign_key_violation } from "../pg/errors";
import type { DbOrTx } from "../pg/queries/helpers";
import {
  partner_webhook_deliveries as deliveries,
  partner_webhook_endpoints as endpoints,
  partner_events,
  type WebhookResult,
} from "../pg/schema/partner";
import {
  DISABLE_AFTER,
  type EndpointRow,
  endpoint_shape,
  type IEndpointView,
  is_uuid,
  load,
  queue_missed,
  RETAIN_DAYS,
  secrets_of,
  view_of,
} from "./webhook-endpoints";
import {
  EXCERPT_MAX,
  type IPostOpts,
  is_delivered,
  post_signed,
  post_via_ingress,
  SPONSOR_EVENTS_PATH,
  type SendReason,
} from "./webhook-send";

/** a failed push is retried this long, from the delivery's start (the event's
 * `created_at`, or the moment a resend, a resume or a passing test queued it again) */
export const RETRY_FOR_MS = 72 * 60 * 60 * 1000;
/** a claimed attempt that never recorded its result is retaken after this */
export const LEASE_MS = 2 * 60 * 1000;
/** the envelope type of a signed test: no event stands behind it */
export const TEST_TYPE = "test.ping";

/** seconds to wait after the nth failed attempt: 30s doubling to an hour */
export const backoff_s = (attempts: number): number =>
  Math.min(30 * 2 ** Math.max(attempts - 1, 0), 3600);

const db_now_plus = (ms: number) =>
  sql`now() + make_interval(secs => ${ms / 1000})`;

/** no attempt is in flight on the row: never claimed, or the lease has lapsed */
export const unclaimed = sql`(${deliveries.claimed_until} is null or ${deliveries.claimed_until} <= now())`;

export type Attempt = "delivered" | "failed" | "abandoned" | "skipped";

/** queues the event for every enabled endpoint of its nonprofit that takes its
 * type, from the endpoint's creation on (an endpoint made after an event does
 * not receive it). a delivery already there is left as it is */
export async function fan_out(db: DbOrTx, event_id: string): Promise<void> {
  await db.execute(sql`
    insert into partner_webhook_deliveries
      (endpoint_id, event_id, event_type, result, attempts, last_attempt_at, next_attempt_at, created_at, occurred_at)
    select w.id, e.id, e.type, 'retrying', 0, now(), now(), e.created_at, e.created_at
    from partner_events e
    join partner_webhook_endpoints w on w.npo_id = e.npo_id
    where e.id = ${event_id} and w.state = 'enabled' and e.type = any(w.event_types)
      and e.created_at >= w.created_at
    on conflict (endpoint_id, event_id) do nothing
  `);
}

/** the same for every event still inside its retry window that an enabled
 * endpoint has no delivery for, from the endpoint's creation on: a push
 * that never went out is found here */
export async function fan_out_missing(db: DbOrTx): Promise<void> {
  await db.execute(sql`
    insert into partner_webhook_deliveries
      (endpoint_id, event_id, event_type, result, attempts, last_attempt_at, next_attempt_at, created_at, occurred_at)
    select w.id, e.id, e.type, 'retrying', 0, now(), now(), e.created_at, e.created_at
    from partner_events e
    join partner_webhook_endpoints w on w.npo_id = e.npo_id
    where w.state = 'enabled' and e.type = any(w.event_types)
      and e.created_at > ${db_now_plus(-RETRY_FOR_MS)}
      and e.created_at >= w.created_at
      and not exists (
        select 1 from partner_webhook_deliveries d
        where d.endpoint_id = w.id and d.event_id = e.id
      )
    on conflict (endpoint_id, event_id) do nothing
  `);
}

/** queues one existing event for one enabled endpoint regardless of whether
 * the event predates the endpoint, with a fresh 72-hour retry window. re-queues
 * an existing non-in-flight row (e.g. a replacement hosted site reusing the
 * endpoint or an abandoned delivery) while leaving any claimed attempt alone */
export async function queue_initial_delivery(
  db: DbOrTx,
  endpoint_id: string,
  event_id: string
): Promise<void> {
  await db.execute(sql`
    insert into partner_webhook_deliveries
      (endpoint_id, event_id, event_type, result, attempts, last_attempt_at, next_attempt_at, created_at, occurred_at)
    select w.id, e.id, e.type, 'retrying', 0, now(), now(), now(), e.created_at
    from partner_events e
    join partner_webhook_endpoints w on w.npo_id = e.npo_id
    where w.id = ${endpoint_id} and e.id = ${event_id}
      and w.state = 'enabled' and e.type = any(w.event_types)
    on conflict (endpoint_id, event_id) do update
      set result = 'retrying',
          next_attempt_at = now(),
          created_at = now()
      where partner_webhook_deliveries.claimed_until is null
         or partner_webhook_deliveries.claimed_until <= now()
  `);
}

/** the endpoint still takes this delivery's type. a delivery whose type was
 * dropped while its attempt was out ends with the attempt, not at the 72-hour
 * give-up */
const still_taken = sql`exists (select 1 from partner_webhook_endpoints w where w.id = ${deliveries.endpoint_id} and ${deliveries.event_type} = any(w.event_types))`;

/** failures are counted at most once per endpoint per this long: a burst of
 * queued events failing together is one outage, not fourteen */
export const FAILURE_COUNT_EVERY_S = 60;

/** delivers an event or test ping to `endpoint`. routes over `TENANT_INGRESS`
 * (host-authenticated, no HMAC) ONLY when `endpoint.url` matches this
 * nonprofit's own registry-derived hosted site events URL and no custom
 * `transport` was supplied; external/self-hosted URLs always stay on signed
 * public HTTPS */
async function post_endpoint(
  db: DbOrTx,
  endpoint: EndpointRow,
  id: string,
  body: string,
  opts: IPostOpts
) {
  if (!opts.transport) {
    const binding = opts.tenant_ingress ?? tenant_ingress_binding();
    if (binding) {
      const site = await get_site(db, endpoint.npo_id);
      if (
        site &&
        endpoint.url ===
          `https://${site_host(site.label)}${SPONSOR_EVENTS_PATH}`
      ) {
        return post_via_ingress(site.label, id, body, {
          binding,
          now: opts.now,
        });
      }
    }
  }
  return post_signed(endpoint.url, id, body, secrets_of(endpoint), opts);
}

/** one attempt of one delivery, claimed first so a push and the sweep never
 * send it at once (`claimed_until` holds while it is in flight). the event is
 * signed afresh with every secret that holds. any answer outside 2xx is a
 * failure, retried with backoff for 72 hours; the 14th counted failure in a
 * row disables the endpoint, reported once. never throws: an unexpected error
 * is reported and the delivery left to be retaken when its lease lapses */
export async function attempt_delivery(
  db: DbOrTx,
  id: string,
  opts: IPostOpts = {}
): Promise<Attempt> {
  try {
    return await attempt(db, id, opts);
  } catch (err) {
    report_error(err, { where: "partner-webhook", delivery_id: id });
    return "failed";
  }
}

async function attempt(
  db: DbOrTx,
  id: string,
  opts: IPostOpts
): Promise<Attempt> {
  const [claimed] = await db
    .update(deliveries)
    .set({ claimed_until: db_now_plus(LEASE_MS) })
    .where(
      and(
        eq(deliveries.id, id),
        eq(deliveries.result, "retrying"),
        lte(deliveries.next_attempt_at, sql`now()`),
        unclaimed,
        sql`exists (select 1 from partner_webhook_endpoints w where w.id = partner_webhook_deliveries.endpoint_id and w.state = 'enabled' and partner_webhook_deliveries.event_type = any(w.event_types))`
      )
    )
    .returning({
      id: deliveries.id,
      endpoint_id: deliveries.endpoint_id,
      event_id: deliveries.event_id,
      attempts: deliveries.attempts,
      last_status: deliveries.last_status,
      past_retry: sql<boolean>`${deliveries.created_at} < ${db_now_plus(-RETRY_FOR_MS)}`,
    });
  if (!claimed) return "skipped";

  const close = async (why: string | null) => {
    await db
      .update(deliveries)
      .set({ result: "abandoned", next_attempt_at: null, claimed_until: null })
      .where(eq(deliveries.id, id));
    if (why) {
      report_error(new Error(why), {
        where: "partner-webhook",
        endpoint_id: claimed.endpoint_id,
        event_id: claimed.event_id,
        last_status: claimed.last_status,
      });
    }
    return "abandoned" as const;
  };

  const [event] = await db
    .select()
    .from(partner_events)
    .where(eq(partner_events.id, claimed.event_id));
  if (!event) return close(null);
  if (claimed.past_retry) {
    return close("partner webhook delivery gave up after 72 hours");
  }
  const endpoint = await endpoint_row(db, claimed.endpoint_id);
  // the claim saw it enabled; a url change since moves it back to its test
  if (endpoint?.state !== "enabled") {
    // released with its type's verdict: a type dropped meanwhile ends here
    await db
      .update(deliveries)
      .set({
        claimed_until: null,
        result: sql`case when ${still_taken} then 'retrying' else 'abandoned' end`,
        next_attempt_at: sql`case when ${still_taken} then ${deliveries.next_attempt_at} else null end`,
      })
      .where(eq(deliveries.id, id));
    return "skipped";
  }

  const body = JSON.stringify({
    id: event.id,
    seq: event.seq,
    type: event.type,
    created_at: new Date(event.created_at).toISOString(),
    data: event.data,
  });
  const res = await post_endpoint(db, endpoint, event.id, body, opts);

  if (is_delivered(res.status)) {
    await db
      .update(deliveries)
      .set({
        result: "delivered",
        next_attempt_at: null,
        claimed_until: null,
        last_status: res.status,
        last_attempt_at: sql`now()`,
        attempts: sql`${deliveries.attempts} + 1`,
      })
      .where(eq(deliveries.id, id));
    await db
      .update(endpoints)
      .set({ consecutive_failures: 0, last_success_at: sql`now()` })
      .where(eq(endpoints.id, endpoint.id));
    return "delivered";
  }

  const attempts = claimed.attempts + 1;
  await db
    .update(deliveries)
    .set({
      attempts,
      last_status: res.status,
      last_attempt_at: sql`now()`,
      result: sql`case when ${still_taken} then 'retrying' else 'abandoned' end`,
      next_attempt_at: sql`case when ${still_taken} then now() + make_interval(secs => ${backoff_s(attempts)}) else null end`,
      claimed_until: null,
    })
    .where(eq(deliveries.id, id));
  await record_failure(db, endpoint, res.status);
  return "failed";
}

/** counts a failed delivery against an enabled endpoint, at most once per
 * `FAILURE_COUNT_EVERY_S`: the first failure after that, by the database's
 * clock, is counted. the count and the time it was last counted move in one
 * statement, so attempts racing each other count once. the 14th counted
 * failure in a row disables the endpoint. the flip is its own guarded
 * statement, so only the attempt that makes it reports it */
async function record_failure(
  db: DbOrTx,
  endpoint: EndpointRow,
  status: number | null
): Promise<void> {
  const due = sql`(${endpoints.last_failure_at} is null or ${endpoints.last_failure_at} < now() - make_interval(secs => ${FAILURE_COUNT_EVERY_S}))`;
  const [counted] = await db
    .update(endpoints)
    .set({
      consecutive_failures: sql`case when ${due} then ${endpoints.consecutive_failures} + 1 else ${endpoints.consecutive_failures} end`,
      last_failure_at: sql`case when ${due} then now() else ${endpoints.last_failure_at} end`,
      last_failure_status: sql`case when ${due} then ${status}::int else ${endpoints.last_failure_status} end`,
    })
    .where(and(eq(endpoints.id, endpoint.id), eq(endpoints.state, "enabled")))
    .returning({ n: endpoints.consecutive_failures });
  if (!counted || counted.n < DISABLE_AFTER) return;
  const flipped = await db
    .update(endpoints)
    .set({ state: "disabled", updated_at: sql`now()` })
    .where(
      and(
        eq(endpoints.id, endpoint.id),
        eq(endpoints.state, "enabled"),
        sql`${endpoints.consecutive_failures} >= ${DISABLE_AFTER}`
      )
    )
    .returning({ id: endpoints.id });
  if (flipped.length === 0) return;
  report_error(
    new Error(
      `partner webhook endpoint disabled after ${DISABLE_AFTER} failures`
    ),
    {
      where: "partner-webhook",
      endpoint_id: endpoint.id,
      npo_id: endpoint.npo_id,
      last_status: status,
    }
  );
}

async function endpoint_row(
  db: DbOrTx,
  id: string
): Promise<EndpointRow | null> {
  const [row] = await db
    .select(endpoint_shape)
    .from(endpoints)
    .where(eq(endpoints.id, id));
  return (row as EndpointRow | undefined) ?? null;
}

/** what the sweep does ahead of its sends: gives up on a delivery past its 72
 * hours (alerted when its endpoint is enabled: a paused or disabled one is not
 * failing), drops what is past 90 days from its event's time, and ends an
 * overlap that has run out */
export async function expire(db: DbOrTx): Promise<void> {
  const gave_up = await db
    .update(deliveries)
    .set({ result: "abandoned", next_attempt_at: null })
    .where(
      and(
        eq(deliveries.result, "retrying"),
        sql`${deliveries.created_at} < ${db_now_plus(-RETRY_FOR_MS)}`,
        sql`${deliveries.next_attempt_at} <= now()`,
        unclaimed
      )
    )
    .returning({
      id: deliveries.id,
      endpoint_id: deliveries.endpoint_id,
      event_id: deliveries.event_id,
      event_type: deliveries.event_type,
      last_status: deliveries.last_status,
      state: sql<
        string | null
      >`(select w.state from partner_webhook_endpoints w where w.id = partner_webhook_deliveries.endpoint_id)`,
    });
  for (const g of gave_up) {
    if (g.state !== "enabled") continue;
    report_error(new Error("partner webhook delivery gave up after 72 hours"), {
      where: "partner-webhook",
      endpoint_id: g.endpoint_id,
      event_id: g.event_id,
      type: g.event_type,
      last_status: g.last_status,
    });
  }
  await db
    .delete(deliveries)
    .where(
      sql`${deliveries.occurred_at} < now() - make_interval(days => ${RETAIN_DAYS})`
    );
  await db
    .update(endpoints)
    .set({ previous_secret_sealed: null, previous_secret_until: null })
    .where(sql`${endpoints.previous_secret_until} <= now()`);
}

export interface IDeliveryView {
  event_id: string;
  type: string;
  result: WebhookResult;
  attempts: number;
  /** null until the first attempt */
  last_attempt_at: string | null;
  last_status: number | null;
  next_attempt_at: string | null;
  created_at: string;
}

const delivery_view = (r: typeof deliveries.$inferSelect): IDeliveryView => ({
  event_id: r.event_id,
  type: r.event_type,
  result: r.result,
  attempts: r.attempts,
  last_attempt_at: r.attempts > 0 ? r.last_attempt_at : null,
  last_status: r.last_status,
  next_attempt_at: r.next_attempt_at,
  created_at: r.created_at,
});

export const LOG_MAX = 100;

const cursor_of = (r: { occurred_at: string; id: string }) =>
  Buffer.from(`${r.occurred_at}|${r.id}`).toString("base64url");

const CURSOR_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;

function read_cursor(raw: string): { at: string; id: string } | null {
  const [at, id] = Buffer.from(raw, "base64url").toString().split("|");
  // the iso time `cursor_of` wrote, never anything Postgres might refuse
  if (!at || !id || !is_uuid(id) || !CURSOR_TIME.test(at)) return null;
  // a time that has the right shape but is not a date (month 13, 30 February,
  // year 0) would fail in Postgres: it must come back as a refusal, not a 500
  const ms = Date.parse(at);
  if (Number.isNaN(ms)) return null;
  if (new Date(ms).toISOString().slice(0, 19) !== at.slice(0, 19)) return null;
  if (at.startsWith("0000")) return null;
  return { at, id };
}

export type LogResult =
  | { ok: true; deliveries: IDeliveryView[]; next_cursor: string | null }
  | { ok: false; code: "not_found" | "bad_cursor" };

/** the endpoint's deliveries, newest first by when each entered the log, a page at a time */
export async function list_deliveries(
  db: DbOrTx,
  npo_id: number,
  endpoint_id: string,
  q: { result?: WebhookResult; limit?: number; cursor?: string }
): Promise<LogResult> {
  if (!(await load(db, npo_id, endpoint_id))) {
    return { ok: false, code: "not_found" };
  }
  const after = q.cursor ? read_cursor(q.cursor) : null;
  if (q.cursor && !after) return { ok: false, code: "bad_cursor" };
  const limit = Math.min(q.limit ?? 50, LOG_MAX);
  const rows = await db
    .select()
    .from(deliveries)
    .where(
      and(
        eq(deliveries.endpoint_id, endpoint_id),
        q.result ? eq(deliveries.result, q.result) : undefined,
        after
          ? sql`(${deliveries.occurred_at}, ${deliveries.id}) < (${after.at}::timestamptz, ${after.id}::uuid)`
          : undefined
      )
    )
    .orderBy(
      // written out: the index is `desc nulls last`, and a plain `desc` sorts
      // nulls first, which the planner cannot serve from it
      sql`${deliveries.occurred_at} desc nulls last`,
      sql`${deliveries.id} desc nulls last`
    )
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  return {
    ok: true,
    deliveries: page.map(delivery_view),
    next_cursor: rows.length > limit ? cursor_of(page[page.length - 1]) : null,
  };
}

export type ResendResult =
  | { ok: true; delivery: IDeliveryView }
  | {
      ok: false;
      code:
        | "not_found"
        | "retention_expired"
        | "not_subscribed"
        | "delivery_in_flight";
    }
  | { ok: false; code: "invalid_state"; message: string };

/** queues one new attempt of an event the endpoint was sent, or never had queued:
 * `retrying`, next attempt now, a fresh 72 hours. a delivered event is sent
 * again when asked. an event past the 90 days kept is refused */
export async function resend_delivery(
  db: DbOrTx,
  npo_id: number,
  endpoint_id: string,
  event_id: string
): Promise<ResendResult> {
  const endpoint = await load(db, npo_id, endpoint_id);
  if (!endpoint || event_id.startsWith("test_")) {
    return { ok: false, code: "not_found" };
  }
  if (endpoint.state !== "enabled") {
    return {
      ok: false,
      code: "invalid_state",
      message:
        "Nothing is sent to this endpoint now. Resume it or send a test first.",
    };
  }
  const [event] = await db
    .select({
      id: partner_events.id,
      type: partner_events.type,
      created_at: partner_events.created_at,
      kept: sql<boolean>`${partner_events.created_at} > now() - make_interval(days => ${RETAIN_DAYS})`,
    })
    .from(partner_events)
    .where(
      and(eq(partner_events.id, event_id), eq(partner_events.npo_id, npo_id))
    );
  if (!event) {
    const [seen] = await db
      .select({ id: deliveries.id })
      .from(deliveries)
      .where(
        and(
          eq(deliveries.endpoint_id, endpoint_id),
          eq(deliveries.event_id, event_id)
        )
      );
    // a delivery whose event is gone was pruned with it
    return { ok: false, code: seen ? "retention_expired" : "not_found" };
  }
  if (!event.kept) return { ok: false, code: "retention_expired" };
  if (!endpoint.event_types.includes(event.type)) {
    return { ok: false, code: "not_subscribed" };
  }
  const [row] = await db
    .insert(deliveries)
    .values({
      endpoint_id,
      event_id,
      event_type: event.type,
      result: "retrying",
      next_attempt_at: sql`now()`,
      occurred_at: event.created_at,
    })
    .onConflictDoUpdate({
      target: [deliveries.endpoint_id, deliveries.event_id],
      set: {
        result: "retrying",
        next_attempt_at: sql`now()`,
        created_at: sql`now()`,
      },
      // an attempt in flight is not put back: it records its own result
      setWhere: unclaimed,
    })
    .returning();
  if (!row) return { ok: false, code: "delivery_in_flight" };
  return { ok: true, delivery: delivery_view(row) };
}

export interface ITestResult {
  /** the endpoint answered with a 2xx */
  delivered: boolean;
  status: number | null;
  /** when the test was sent */
  at: string;
  /** the answer's first characters; empty with no answer */
  excerpt: string;
  /** why nothing was delivered, when it wasn't the endpoint's answer */
  reason: SendReason | null;
  endpoint: IEndpointView;
}

/** one signed `test.ping` to this endpoint only: not an event, never pulled,
 * recorded in the endpoint's log. a 2xx answer enables an endpoint that was awaiting
 * its test or disabled, sends what it missed, and clears its failure count */
export async function send_test(
  db: DbOrTx,
  npo_id: number,
  id: string,
  opts: IPostOpts = {}
): Promise<ITestResult | null> {
  const endpoint = await load(db, npo_id, id);
  if (!endpoint) return null;
  const at = new Date((opts.now ?? Date.now)()).toISOString();
  const test_id = `test_${crypto.randomUUID()}`;
  const body = JSON.stringify({
    id: test_id,
    seq: 0,
    type: TEST_TYPE,
    created_at: at,
    data: {},
  });
  const res = await post_endpoint(db, endpoint, test_id, body, opts);
  const delivered = is_delivered(res.status);
  try {
    await db.insert(deliveries).values({
      endpoint_id: id,
      event_id: test_id,
      event_type: TEST_TYPE,
      result: delivered ? "delivered" : "failed",
      attempts: 1,
      last_status: res.status,
    });
  } catch (err) {
    // the endpoint was removed while the test was out
    if (is_foreign_key_violation(err)) return null;
    throw err;
  }
  if (delivered) {
    await db.transaction(async (tx) => {
      const row = await load(tx, npo_id, id, true);
      if (!row) return;
      // a test of a url the partner has since changed proves nothing of the
      // new one
      if (row.url !== endpoint.url) return;
      const enable = row.state === "awaiting_test" || row.state === "disabled";
      await tx
        .update(endpoints)
        .set({
          consecutive_failures: 0,
          last_success_at: sql`now()`,
          ...(enable
            ? { state: "enabled" as const, updated_at: sql`now()` }
            : {}),
        })
        .where(eq(endpoints.id, id));
      if (enable) await queue_missed(tx, npo_id, id, row.event_types);
    });
  }
  const now_row = await load(db, npo_id, id);
  if (!now_row) return null;
  return {
    delivered,
    status: res.status,
    at,
    excerpt: res.excerpt.slice(0, EXCERPT_MAX),
    reason: res.reason,
    endpoint: view_of(now_row),
  };
}
