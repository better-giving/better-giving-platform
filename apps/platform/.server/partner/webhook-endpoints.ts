import { randomBytes } from "node:crypto";
import { and, asc, eq, getTableColumns, sql } from "drizzle-orm";
import type { DbOrTx } from "../pg/queries/helpers";
import {
  partner_webhook_endpoints as endpoints,
  type WebhookState,
} from "../pg/schema/partner";
import { EVENT_TYPES } from "./event-types";
import { RETAIN_MS } from "./events";
import { seal, unseal } from "./keys";
import { check_url } from "./webhook-send";

/** endpoints a nonprofit may hold, whatever their state */
export const MAX_ENDPOINTS = 3;
/** a rotation's old secret keeps signing this long */
export const OVERLAP_HOURS = 24;
/** failures in a row that disable an endpoint */
export const DISABLE_AFTER = 14;
/** an event is kept, and so can be queued again, as long as the pull keeps it */
export const RETAIN_DAYS = RETAIN_MS / (24 * 3600 * 1000);

export interface IEndpointView {
  id: string;
  url: string;
  types: string[];
  state: WebhookState;
  /** a signed test answered with a 2xx is what enables the endpoint */
  test_required: boolean;
  last4: string;
  /** only while a rotation's overlap holds */
  previous_last4?: string;
  previous_secret_until?: string;
  consecutive_failures: number;
  last_success_at: string | null;
  last_failure_at: string | null;
  last_failure_status: number | null;
  created_at: string;
  updated_at: string;
}

export const endpoint_shape = {
  ...getTableColumns(endpoints),
  // the database's clock decides whether an overlap still holds
  overlap: sql<boolean>`${endpoints.previous_secret_until} > now()`,
};

export type EndpointRow = typeof endpoints.$inferSelect & {
  overlap: boolean | null;
};

/** the secrets to sign with: the current one, and the previous one while its
 * overlap holds. current first */
export function secrets_of(row: {
  secret_sealed: string;
  previous_secret_sealed: string | null;
  overlap: boolean | null;
}): string[] {
  const out = [unseal(row.secret_sealed)];
  if (row.overlap && row.previous_secret_sealed) {
    out.push(unseal(row.previous_secret_sealed));
  }
  return out;
}

/** the last 4 characters of the secret as it was shown, `whsec_` and the `=`
 * padding left off: the base64 form always ends in `=`, which shows less of the
 * secret. `+` and `/` are real characters of the value a partner copied, so
 * they stay as they are */
export const last4_of = (secret: string): string =>
  secret
    .replace(/^whsec_/, "")
    .replace(/=+$/, "")
    .slice(-4);

export function view_of(row: EndpointRow): IEndpointView {
  const v: IEndpointView = {
    id: row.id,
    url: row.url,
    types: row.event_types,
    state: row.state,
    test_required: row.state === "awaiting_test",
    last4: last4_of(unseal(row.secret_sealed)),
    consecutive_failures: row.consecutive_failures,
    last_success_at: row.last_success_at,
    last_failure_at: row.last_failure_at,
    last_failure_status: row.last_failure_status,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
  if (row.overlap && row.previous_secret_sealed && row.previous_secret_until) {
    v.previous_last4 = last4_of(unseal(row.previous_secret_sealed));
    v.previous_secret_until = row.previous_secret_until;
  }
  return v;
}

const new_secret = () => `whsec_${randomBytes(32).toString("base64")}`;

const own = (npo_id: number, id: string) =>
  and(eq(endpoints.id, id), eq(endpoints.npo_id, npo_id));

export async function list_endpoints(
  db: DbOrTx,
  npo_id: number
): Promise<IEndpointView[]> {
  const rows = await db
    .select(endpoint_shape)
    .from(endpoints)
    .where(eq(endpoints.npo_id, npo_id))
    .orderBy(asc(endpoints.created_at), asc(endpoints.id));
  return rows.map(view_of);
}

/** null when the id is unknown, not a uuid, or another nonprofit's */
export async function get_endpoint(
  db: DbOrTx,
  npo_id: number,
  id: string
): Promise<IEndpointView | null> {
  const row = await load(db, npo_id, id);
  return row ? view_of(row) : null;
}

export async function load(
  db: DbOrTx,
  npo_id: number,
  id: string,
  lock = false
): Promise<EndpointRow | null> {
  if (!UUID.test(id)) return null;
  const q = db.select(endpoint_shape).from(endpoints).where(own(npo_id, id));
  const [row] = await (lock ? q.for("update") : q);
  return (row as EndpointRow | undefined) ?? null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const is_uuid = (s: string) => UUID.test(s);

export type EndpointResult =
  | { ok: true; endpoint: IEndpointView }
  | { ok: false; code: "not_found" }
  | { ok: false; code: "invalid_state"; message: string };

export type CreateResult =
  | { ok: true; endpoint: IEndpointView; secret: string }
  | { ok: false; code: "endpoint_limit"; count: number }
  | { ok: false; code: "invalid_url"; message: string };

/** a new endpoint in `awaiting_test`, with its secret shown here and nowhere
 * else. the cap counts every state, and the count is taken under a lock per
 * nonprofit so two creates can't both pass it */
export async function create_endpoint(
  db: DbOrTx,
  args: {
    npo_id: number;
    url: string;
    types?: readonly string[];
    created_by?: string | null;
  }
): Promise<CreateResult> {
  const checked = check_url(args.url);
  if (!checked.ok)
    return { ok: false, code: "invalid_url", message: checked.message };
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext('partner_webhook_endpoints'), ${args.npo_id})`
    );
    const [{ n }] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(endpoints)
      .where(eq(endpoints.npo_id, args.npo_id));
    if (n >= MAX_ENDPOINTS) {
      return { ok: false as const, code: "endpoint_limit" as const, count: n };
    }
    const secret = new_secret();
    const [inserted] = await tx
      .insert(endpoints)
      .values({
        npo_id: args.npo_id,
        url: checked.url,
        event_types: [...(args.types ?? EVENT_TYPES)],
        state: "awaiting_test",
        secret_sealed: seal(secret),
        created_by: args.created_by ?? null,
      })
      .returning({ id: endpoints.id });
    const row = (await load(tx, args.npo_id, inserted.id))!;
    return { ok: true as const, endpoint: view_of(row), secret };
  });
}

/** a changed url returns the endpoint to `awaiting_test`, whatever state it
 * was in, and clears its failure count; event types alone change nothing else */
export async function update_endpoint(
  db: DbOrTx,
  npo_id: number,
  id: string,
  patch: { url?: string; types?: readonly string[] }
): Promise<
  EndpointResult | { ok: false; code: "invalid_url"; message: string }
> {
  let next_url: string | undefined;
  if (patch.url !== undefined) {
    const checked = check_url(patch.url);
    if (!checked.ok) {
      return { ok: false, code: "invalid_url", message: checked.message };
    }
    next_url = checked.url;
  }
  return db.transaction(async (tx) => {
    const row = await load(tx, npo_id, id, true);
    if (!row) return { ok: false as const, code: "not_found" as const };
    const url_changed = next_url !== undefined && next_url !== row.url;
    await tx
      .update(endpoints)
      .set({
        ...(url_changed
          ? {
              url: next_url,
              state: "awaiting_test" as const,
              consecutive_failures: 0,
            }
          : {}),
        ...(patch.types ? { event_types: [...patch.types] } : {}),
        updated_at: sql`now()`,
      })
      .where(own(npo_id, id));
    if (patch.types) {
      // what the endpoint no longer takes is no longer retried
      const kept = sql.join(
        patch.types.map((t) => sql`${t}`),
        sql`, `
      );
      await tx.execute(sql`
        update partner_webhook_deliveries
        set result = 'abandoned', next_attempt_at = null
        where endpoint_id = ${id}::uuid and result = 'retrying'
          and (claimed_until is null or claimed_until <= now())
          and event_type not in (${kept})
      `);
    }
    return {
      ok: true as const,
      endpoint: view_of((await load(tx, npo_id, id))!),
    };
  });
}

/** stops sends and retries at once. only an enabled endpoint can be paused: a
 * paused one that never passed its test would resume untested */
export async function pause_endpoint(
  db: DbOrTx,
  npo_id: number,
  id: string
): Promise<EndpointResult> {
  return db.transaction(async (tx) => {
    const row = await load(tx, npo_id, id, true);
    if (!row) return { ok: false as const, code: "not_found" as const };
    if (row.state === "paused") {
      return { ok: true as const, endpoint: view_of(row) };
    }
    if (row.state !== "enabled") {
      return {
        ok: false as const,
        code: "invalid_state" as const,
        message: "Only an enabled endpoint can be paused. Send a test first.",
      };
    }
    await tx
      .update(endpoints)
      .set({ state: "paused", updated_at: sql`now()` })
      .where(own(npo_id, id));
    return {
      ok: true as const,
      endpoint: view_of((await load(tx, npo_id, id))!),
    };
  });
}

/** queues every kept event of a type the endpoint takes, from the endpoint's
 * creation on, that was not delivered; the sweep sends them oldest first, by
 * `seq`. a delivered event is never touched. a row already there gets a fresh
 * 72 hours and goes back to `retrying`, due now. a row whose attempt is in
 * flight keeps its claim and its next attempt (that attempt records its own
 * result) but still gets the fresh window, so it is not abandoned on the old
 * deadline once the claim ends */
export async function queue_missed(
  db: DbOrTx,
  npo_id: number,
  id: string,
  types: readonly string[]
): Promise<void> {
  if (types.length === 0) return;
  const list = sql.join(
    types.map((t) => sql`${t}`),
    sql`, `
  );
  await db.execute(sql`
    insert into partner_webhook_deliveries
      (endpoint_id, event_id, event_type, result, attempts, last_attempt_at, next_attempt_at, created_at, occurred_at)
    select ${id}::uuid, e.id, e.type, 'retrying', 0, now(), now(), now(), e.created_at
    from partner_events e
    where e.npo_id = ${npo_id}
      and e.type in (${list})
      and e.created_at > now() - make_interval(days => ${RETAIN_DAYS})
      and e.created_at >= (select w.created_at from partner_webhook_endpoints w where w.id = ${id}::uuid)
    on conflict (endpoint_id, event_id) do update
      set result = 'retrying', created_at = now(),
        next_attempt_at = case
          when partner_webhook_deliveries.claimed_until is null or partner_webhook_deliveries.claimed_until <= now() then now()
          else partner_webhook_deliveries.next_attempt_at
        end
      where partner_webhook_deliveries.result <> 'delivered'
  `);
}

/** enables a paused endpoint and queues what it missed since it was created
 * (`queue_missed`), not only while paused. only a
 * paused endpoint resumes; any other state that is not enabled needs its signed
 * test */
export async function resume_endpoint(
  db: DbOrTx,
  npo_id: number,
  id: string
): Promise<EndpointResult> {
  return db.transaction(async (tx) => {
    const row = await load(tx, npo_id, id, true);
    if (!row) return { ok: false as const, code: "not_found" as const };
    if (row.state === "enabled") {
      return { ok: true as const, endpoint: view_of(row) };
    }
    if (row.state !== "paused") {
      return {
        ok: false as const,
        code: "invalid_state" as const,
        message:
          "This endpoint is not paused. A passing signed test enables it.",
      };
    }
    await tx
      .update(endpoints)
      .set({ state: "enabled", updated_at: sql`now()` })
      .where(own(npo_id, id));
    await queue_missed(tx, npo_id, id, row.event_types);
    return {
      ok: true as const,
      endpoint: view_of((await load(tx, npo_id, id))!),
    };
  });
}

/** a new secret, shown here once. the old one keeps signing beside it for 24
 * hours. refused while an earlier rotation's overlap holds, so only two secrets
 * ever sign and the one the partner is deploying is never pushed out */
export async function rotate_endpoint(
  db: DbOrTx,
  npo_id: number,
  id: string
): Promise<
  | { ok: true; endpoint: IEndpointView; secret: string }
  | { ok: false; code: "not_found" }
  | { ok: false; code: "rotation_in_flight"; until: string }
> {
  return db.transaction(async (tx) => {
    const row = await load(tx, npo_id, id, true);
    if (!row) return { ok: false as const, code: "not_found" as const };
    // a second rotation would push out the secret the partner is still
    // deploying, and its deliveries would fail at once
    if (row.overlap && row.previous_secret_until) {
      return {
        ok: false as const,
        code: "rotation_in_flight" as const,
        until: row.previous_secret_until,
      };
    }
    const secret = new_secret();
    await tx
      .update(endpoints)
      .set({
        secret_sealed: seal(secret),
        previous_secret_sealed: row.secret_sealed,
        previous_secret_until: sql`now() + make_interval(hours => ${OVERLAP_HOURS})`,
        updated_at: sql`now()`,
      })
      .where(own(npo_id, id));
    return {
      ok: true as const,
      endpoint: view_of((await load(tx, npo_id, id))!),
      secret,
    };
  });
}

/** the endpoint and, with it, its deliveries. false once it is gone */
export async function remove_endpoint(
  db: DbOrTx,
  npo_id: number,
  id: string
): Promise<boolean> {
  if (!UUID.test(id)) return false;
  const rows = await db
    .delete(endpoints)
    .where(own(npo_id, id))
    .returning({ id: endpoints.id });
  return rows.length === 1;
}
