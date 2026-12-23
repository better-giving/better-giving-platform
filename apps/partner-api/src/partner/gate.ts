import { report_error } from "@/errors/report";
import { limit_shared, type Quota } from "$/auth/rate-limit";
import { find_live_key } from "$/partner/keys";
import { problem, provider_error, rate_limited } from "$/partner/problem";
import type { Db } from "$/pg/db";
import type { DbOrTx } from "$/pg/queries/helpers";

export const LIST_WRITE_QUOTA: Quota = { max: 120, window_s: 60 };
export const READ_QUOTA: Quota = { max: 1200, window_s: 60 };

const QUOTA = { list_write: LIST_WRITE_QUOTA, read: READ_QUOTA } as const;

export type Bucket = keyof typeof QUOTA;

/** the key's id and nonprofit — the only source of the tenant a request
 * acts on. for `PartnerInternal` Service Binding calls, `id` is
 * `binding:<npo_id>` */
export type LiveKey = { id: string; npo_id: number };

/** what the worker knows about a call that its request does not say. `npo_id`
 * is the nonprofit `PartnerInternal.fetchForNpo` (workers/app.ts) was called
 * for: nothing in a request can set it, and a public call has none */
export interface IPartnerContext {
  npo_id?: number;
}

/** what a partner route's loader or action is called with */
export interface IPartnerArgs<Param extends string = never> {
  request: Request;
  params: Record<Param, string>;
  context: IPartnerContext;
}

/** one charge against this key's bucket, null when it had room. the shared
 * counter, so the quota holds across instances and the 429 can say when the
 * window ends. `db` is never a transaction (`limit_shared`'s rule) */
export async function charge(
  db: Db,
  key_id: string,
  bucket: Bucket
): Promise<Response | null> {
  const r = await limit_shared(
    `partner:${bucket}:${key_id}`,
    QUOTA[bucket],
    db
  );
  return r.ok ? null : rate_limited(r.retry_after_s);
}

export async function require_live_key(
  db: DbOrTx,
  request: Request,
  context?: IPartnerContext
): Promise<LiveKey | Response> {
  const internal_npo = context?.npo_id;
  if (internal_npo !== undefined) {
    if (!Number.isInteger(internal_npo) || internal_npo <= 0) {
      return problem("key_invalid");
    }
    return { id: `binding:${internal_npo}`, npo_id: internal_npo };
  }
  const token = bearer_token(request);
  const live = token ? await find_live_key(db, token) : null;
  return live ?? problem("key_invalid");
}

function bearer_token(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header) return null;
  return /^Bearer\s+(\S+)$/i.exec(header)?.[1] ?? null;
}

/** a live key, charged against the bucket the route names */
export async function open_key(
  db: Db,
  request: Request,
  bucket: Bucket,
  context?: IPartnerContext
): Promise<LiveKey | Response> {
  const live = await require_live_key(db, request, context);
  if (live instanceof Response) return live;
  return (await charge(db, live.id, bucket)) ?? live;
}

/** an unexpected throw, reported and answered as problem JSON. the report
 * carries method and path only — never headers, where the key rides */
export function partner_failure(err: unknown, request: Request): Response {
  report_error(err, {
    where: "partner",
    method: request.method,
    path: new URL(request.url).pathname,
  });
  return provider_error(500);
}

/** a partner route's loader or action, answering a throw with
 * `partner_failure` */
export function partner_route<A extends { request: Request }>(
  handler: (args: A) => Response | Promise<Response>
): (args: A) => Promise<Response> {
  return async (args) => {
    try {
      return await handler(args);
    } catch (err) {
      return partner_failure(err, args.request);
    }
  };
}
