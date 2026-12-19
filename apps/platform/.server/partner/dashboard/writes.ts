import { createHash } from "node:crypto";
import { and, eq, lt } from "drizzle-orm";
import * as v from "valibot";
import { resp } from "@/helpers/https";
import { usd_minor } from "../../connector/money";
import type { Db } from "../../pg/db";
import type { DbOrTx } from "../../pg/queries/helpers";
import { partner_dashboard_idempotency } from "../../pg/schema/partner";
import { idempotency_in_progress, problem } from "../problem";

/** a dashboard write's `amount_minor`: whole minor units, range-checked by
 * the shared page schema after this shape check, not here */
const amount_minor = v.pipe(
  v.number(),
  v.integer(),
  v.minValue(-1_000_000_000_000_000),
  v.maxValue(1_000_000_000_000_000)
);

export const PayoutMinimumBody = v.strictObject({
  minimum_minor: amount_minor,
});

export const MoveBody = v.strictObject({
  from: v.picklist(["savings", "investments"]),
  amount_minor,
});

export const SOURCE_OF = { savings: "liq", investments: "lock" } as const;

/** whole minor units as the plain dollar string the page schemas read:
 * 1050 is "10.50", -250 is "-2.50", never a float's spelling */
export function dollars_str(minor: number): string {
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** the balances a write leaves, in minor units, as `GET /dashboard` reads them */
export const balances_row = (b: {
  cash: number;
  liq: number;
  lock: number;
}) => ({
  grants_minor: usd_minor(b.cash),
  savings_minor: usd_minor(b.liq),
  investments_minor: usd_minor(b.lock),
});

/** the `Idempotency-Key` both POSTs require: 1 to 255 characters, else a
 * 400 naming the header (never its value, which no answer echoes) */
export function require_idem_key(request: Request): string | Response {
  const key = request.headers.get("idempotency-key");
  if (key !== null && key.length >= 1 && key.length <= 255) return key;
  return problem("invalid_request", {
    errors: [
      { path: "Idempotency-Key", message: "Must be 1 to 255 characters." },
    ],
  });
}

/** a write's JSON body against its shape: not JSON at all, and a field the
 * shape refuses, are both a 400 naming the field. issue messages are not
 * carried over, so none can quote a value the caller sent */
export async function read_body<S extends v.GenericSchema>(
  request: Request,
  schema: S
): Promise<v.InferOutput<S> | Response> {
  const raw: unknown = await request.json().catch(() => undefined);
  if (raw === undefined) {
    return problem("invalid_request", { detail: "The body is not JSON." });
  }
  const parsed = v.safeParse(schema, raw);
  if (!parsed.success) {
    return problem("invalid_request", {
      errors: parsed.issues.map((i) => ({
        path: v.getDotPath(i) ?? "",
        message: "is not valid",
      })),
    });
  }
  return parsed.output;
}

const sha256_hex = (value: string) =>
  createHash("sha256").update(value, "utf8").digest("hex");

/** the fingerprint a key's row stores: the operation and the validated body,
 * built by the caller in a fixed key order, so a retry that only restyles
 * its JSON still matches */
export const request_hash_of = (operation: string, body: object) =>
  sha256_hex(`${operation}\n${JSON.stringify(body)}`);

const NO_STORE = { "cache-control": "no-store" };
/** a stored answer is replayed for this long, then the key may be reused */
const IDEM_MS = 24 * 60 * 60 * 1000;
/** a claim this old belongs to a request that died without finishing it */
const PENDING_RECLAIM_MS = 60_000;
const RETRY_AFTER_S = 5;

/** what a stored write answers: carried out of the transaction that wrote it */
export interface IStoredAnswer {
  status: number;
  body: Record<string, unknown>;
}

const mine = (npo_id: number, idem_key: string) =>
  and(
    eq(partner_dashboard_idempotency.npo_id, npo_id),
    eq(partner_dashboard_idempotency.idem_key, idem_key)
  );

/**
 * One logical dashboard write per `(npo_id, Idempotency-Key)` for 24 hours.
 * The claim, the handler's write and the stored answer commit together, so
 * a write that landed always has its answer to replay and one that did not
 * leaves the key free. The handler joins that transaction (`tx`): it
 * returns an {@link IStoredAnswer} to store, or a refusal `Response`, which
 * wrote nothing and frees the key. A replay of a stored answer is a 200
 * carrying the first answer's body, whatever status the first answer had.
 * A claim left `pending` by a request that died elsewhere answers 409 with
 * `retry-after` while it is fresh, and is taken over once it is stale.
 */
export async function with_dashboard_idempotency(
  db: Db,
  npo_id: number,
  idem_key: string,
  request_hash: string,
  handler: (tx: DbOrTx) => Promise<IStoredAnswer | Response>
): Promise<Response> {
  return db.transaction(async (pg) => {
    const now = Date.now();
    // an answer past its day no longer holds the key, nor a claim its
    // request can no longer be running under
    await pg
      .delete(partner_dashboard_idempotency)
      .where(
        and(
          mine(npo_id, idem_key),
          lt(
            partner_dashboard_idempotency.created_at,
            new Date(now - IDEM_MS).toISOString()
          )
        )
      );
    await pg
      .delete(partner_dashboard_idempotency)
      .where(
        and(
          mine(npo_id, idem_key),
          eq(partner_dashboard_idempotency.status, "pending"),
          lt(
            partner_dashboard_idempotency.created_at,
            new Date(now - PENDING_RECLAIM_MS).toISOString()
          )
        )
      );

    const inserted = await pg
      .insert(partner_dashboard_idempotency)
      .values({ npo_id, idem_key, request_hash, status: "pending" })
      .onConflictDoNothing()
      .returning({ npo_id: partner_dashboard_idempotency.npo_id });

    if (inserted.length !== 1) {
      const [row] = await pg
        .select()
        .from(partner_dashboard_idempotency)
        .where(mine(npo_id, idem_key));
      if (!row) return idempotency_in_progress(RETRY_AFTER_S);
      if (row.request_hash !== request_hash) {
        return problem("idempotency_conflict", {
          detail:
            "This Idempotency-Key was already used for a different request. Send a new key for a new request.",
        });
      }
      if (row.status === "pending") {
        return idempotency_in_progress(RETRY_AFTER_S);
      }
      return resp.json(row.response_body ?? {}, 200, NO_STORE);
    }

    const res = await handler(pg);
    if (res instanceof Response) {
      // a refusal wrote nothing, so free the key for a corrected retry
      if (res.status < 500) {
        await pg
          .delete(partner_dashboard_idempotency)
          .where(mine(npo_id, idem_key));
      }
      return res;
    }

    await pg
      .update(partner_dashboard_idempotency)
      .set({
        status: "stored",
        response_status: res.status,
        response_body: res.body,
      })
      .where(mine(npo_id, idem_key));
    return resp.json(res.body, res.status, NO_STORE);
  });
}
