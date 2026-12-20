import { createHash } from "node:crypto";
import { and, eq, lt } from "drizzle-orm";
import * as v from "valibot";
import { resp } from "@/helpers/https";
import { usd_minor } from "../../connector/money";
import type { Db } from "../../pg/db";
import type { DbOrTx } from "../../pg/queries/helpers";
import { partner_dashboard_idempotency } from "../../pg/schema/partner";
import { idempotency_in_progress, problem } from "../problem";

/** whole minor units, signed and wide: a value under a write's own floor
 * reaches that rule's refusal, not this shape's */
const amount_minor = v.pipe(
  v.number(),
  v.integer(),
  v.minValue(-1_000_000_000_000_000),
  v.maxValue(1_000_000_000_000_000)
);

export const PayoutMinimumBody = v.strictObject({
  minimum_minor: amount_minor,
});

/** whole numbers only: the range and the sum are the page's own rules, so
 * they reach its schema and answer a 422, not this shape's 400 */
const pct = v.pipe(v.number(), v.integer());

export const AllocationBody = v.strictObject({
  payout_pct: pct,
  savings_pct: pct,
  investments_pct: pct,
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
      { path: "Idempotency-Key", message: "must be 1 to 255 characters" },
    ],
  });
}

/** a write's JSON body against its shape: a body that is not JSON is a 400,
 * and so is one the shape refuses, naming the field where the issue has one.
 * issue messages are not carried over, so none can quote a value the
 * caller sent */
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

/** a refusal rolls its transaction back: thrown past it, caught outside */
class Refusal extends Error {
  constructor(readonly response: Response) {
    super("refused");
  }
}

/**
 * One logical dashboard write per `(npo_id, Idempotency-Key)` for 24 hours,
 * in two steps. The claim commits first, on its own, so a duplicate that
 * arrives while the write runs is answered at once: a stored answer
 * replays as a 200 carrying the first answer's body, another body under
 * the key is a 409, and a fresh claim is that 409 with `retry-after`. The
 * write then runs in one transaction that locks the claim row, joins the
 * handler to it and stores the answer in it, so a write that landed
 * always has its answer to replay; two retries racing a stale claim
 * serialize on that lock, and the second reads the stored answer instead
 * of writing again. A handler's refusal `Response` rolls the write back
 * whole: under 500 it frees the key, while a 5xx or a throw leaves the
 * claim pending for the retry, stale after {@link PENDING_RECLAIM_MS},
 * because the write's fate is unknown — the transaction above is what
 * then keeps a takeover
 * from writing twice.
 */
export async function with_dashboard_idempotency(
  db: Db,
  npo_id: number,
  idem_key: string,
  request_hash: string,
  handler: (tx: DbOrTx) => Promise<IStoredAnswer | Response>
): Promise<Response> {
  const now = Date.now();
  // rows past their day hold no key: every write clears them all, so the
  // table stays bounded by the replay window however keys are reused
  await db
    .delete(partner_dashboard_idempotency)
    .where(
      lt(
        partner_dashboard_idempotency.created_at,
        new Date(now - IDEM_MS).toISOString()
      )
    );

  const inserted = await db
    .insert(partner_dashboard_idempotency)
    .values({ npo_id, idem_key, request_hash, status: "pending" })
    .onConflictDoNothing()
    .returning({ npo_id: partner_dashboard_idempotency.npo_id });

  if (inserted.length !== 1) {
    const [row] = await db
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
    if (row.status === "stored") {
      return resp.json(row.response_body ?? {}, 200, NO_STORE);
    }
    if (Date.parse(row.created_at) + PENDING_RECLAIM_MS >= now) {
      return idempotency_in_progress(RETRY_AFTER_S);
    }
    // a stale claim: no answer was stored, and the transaction below
    // decides under the row lock who takes it over
  }

  try {
    return await db.transaction(async (pg) => {
      const [row] = await pg
        .select()
        .from(partner_dashboard_idempotency)
        .where(mine(npo_id, idem_key))
        .for("update");
      if (!row) return idempotency_in_progress(RETRY_AFTER_S);
      if (row.request_hash !== request_hash) {
        return problem("idempotency_conflict", {
          detail:
            "This Idempotency-Key was already used for a different request. Send a new key for a new request.",
        });
      }
      // a racing takeover that lost the lock reads the winner's answer
      if (row.status === "stored") {
        return resp.json(row.response_body ?? {}, 200, NO_STORE);
      }

      const res = await handler(pg);
      if (res instanceof Response) throw new Refusal(res);

      await pg
        .update(partner_dashboard_idempotency)
        .set({
          status: "stored",
          response_status: res.status,
          response_body: res.body,
          // the answer's day runs from when it was stored, not from a
          // claim a takeover inherited
          created_at: new Date().toISOString(),
        })
        .where(mine(npo_id, idem_key));
      return resp.json(res.body, res.status, NO_STORE);
    });
  } catch (err) {
    if (err instanceof Refusal) {
      // the rollback undid the write; a refusal frees the key for a
      // corrected retry, a 5xx keeps the claim for the same one
      if (err.response.status < 500) {
        // a failed cleanup only delays the key: the claim goes stale and
        // a takeover re-checks the write's rules under its lock
        await db
          .delete(partner_dashboard_idempotency)
          .where(
            and(
              mine(npo_id, idem_key),
              eq(partner_dashboard_idempotency.status, "pending")
            )
          )
          .catch(() => {});
      }
      return err.response;
    }
    throw err;
  }
}
