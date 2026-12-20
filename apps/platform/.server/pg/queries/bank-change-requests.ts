import { createHash, randomBytes } from "node:crypto";
import {
  and,
  count,
  desc,
  eq,
  gt,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { db } from "../db";
import { bank_change_requests } from "../schema/banking";
import type { DbOrTx } from "./helpers";

type BankRequest = typeof bank_change_requests.$inferSelect;

/** how long a request waits for its member before it lapses */
export const BANK_REQUEST_TTL_MS = 72 * 60 * 60 * 1000;

/** unconfirmed and not yet lapsed. the clock is the app's, as `expires_at`
 * was written from it */
const open_for = (npo_id: number, now: Date) =>
  and(
    eq(bank_change_requests.npo_id, npo_id),
    isNull(bank_change_requests.confirmed_at),
    gt(bank_change_requests.expires_at, now.toISOString())
  );

/** holds `npo_id`'s bank-account cap until `tx` ends: a caller that takes
 * this before counting waits for any other holder to commit. the cap sums
 * filed accounts and open requests, which no row or unique index covers, so
 * two applications under different Idempotency-Keys would otherwise count the
 * same total and both write past it */
export async function lock_npo_bank_accounts(tx: DbOrTx, npo_id: number) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`bank_accounts:npo:${npo_id}`}, 0))`
  );
}

/** the npo's open requests, leaving out one for `except_wise_id`: the
 * account a confirmation is filing */
export async function npo_open_bank_request_count(
  npo_id: number,
  db_: DbOrTx = db,
  except_wise_id?: string
) {
  const [row] = await db_
    .select({ c: count() })
    .from(bank_change_requests)
    .where(
      and(
        open_for(npo_id, new Date()),
        except_wise_id === undefined
          ? undefined
          : ne(bank_change_requests.wise_recipient_id, except_wise_id)
      )
    );
  return row?.c ?? 0;
}

/** the npo's open requests, newest first */
export async function npo_open_bank_requests(npo_id: number, limit = 10) {
  return db
    .select()
    .from(bank_change_requests)
    .where(open_for(npo_id, new Date()))
    .orderBy(
      desc(bank_change_requests.created_at),
      desc(bank_change_requests.id)
    )
    .limit(limit);
}

/**
 * files a request that lapses `BANK_REQUEST_TTL_MS` from now; undefined when
 * one for the same account is already open. a lapsed one for that account is
 * cleared first: the unique index holds every unconfirmed row, lapsed or not
 */
export async function bank_request_put(
  tx: DbOrTx,
  data: Pick<
    BankRequest,
    | "npo_id"
    | "wise_recipient_id"
    | "bank_summary"
    | "bank_statement_url"
    | "requested_by"
  >
): Promise<BankRequest | undefined> {
  const now = new Date();
  await tx
    .delete(bank_change_requests)
    .where(
      and(
        eq(bank_change_requests.npo_id, data.npo_id),
        eq(bank_change_requests.wise_recipient_id, data.wise_recipient_id),
        isNull(bank_change_requests.confirmed_at),
        lte(bank_change_requests.expires_at, now.toISOString())
      )
    );
  const [row] = await tx
    .insert(bank_change_requests)
    .values({
      ...data,
      created_at: now.toISOString(),
      expires_at: new Date(now.getTime() + BANK_REQUEST_TTL_MS).toISOString(),
    })
    .onConflictDoNothing()
    .returning();
  return row;
}

/** a link token's shape: 32 random bytes, base64url */
export const BANK_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export const bank_token_hash = (token: string) =>
  createHash("sha256").update(token, "utf8").digest("hex");

/** how long a sent link holds before the queue may send a fresh one: a
 * replayed application, or a retry after a send that failed */
export const BANK_TOKEN_RESEND_MS = 10 * 60 * 1000;

/**
 * mints the confirm link's token for an open request and stores its hash,
 * replacing any earlier one; null when the request is confirmed, lapsed or
 * gone, or a link went out under `BANK_TOKEN_RESEND_MS` ago. the token
 * itself is only returned, never stored
 */
export async function issue_bank_request_token(
  db_: DbOrTx,
  id: string,
  now = new Date()
): Promise<{ token: string; row: BankRequest } | null> {
  const token = randomBytes(32).toString("base64url");
  const [row] = await db_
    .update(bank_change_requests)
    .set({
      token_hash: bank_token_hash(token),
      token_sent_at: now.toISOString(),
    })
    .where(
      and(
        eq(bank_change_requests.id, id),
        isNull(bank_change_requests.confirmed_at),
        gt(bank_change_requests.expires_at, now.toISOString()),
        or(
          isNull(bank_change_requests.token_sent_at),
          lt(
            bank_change_requests.token_sent_at,
            new Date(now.getTime() - BANK_TOKEN_RESEND_MS).toISOString()
          )
        )
      )
    )
    .returning();
  return row ? { token, row } : null;
}

/** takes back a token whose email never went, so the queue's retry sends
 * again at once */
export async function withdraw_bank_request_token(
  db_: DbOrTx,
  id: string,
  token: string
) {
  await db_
    .update(bank_change_requests)
    .set({ token_hash: null, token_sent_at: null })
    .where(
      and(
        eq(bank_change_requests.id, id),
        eq(bank_change_requests.token_hash, bank_token_hash(token))
      )
    );
}

/** the request a link token names, confirmed or not; `lock` holds the row
 * for the rest of the transaction */
export async function bank_request_by_token(
  db_: DbOrTx,
  token: string,
  lock = false
): Promise<BankRequest | undefined> {
  if (!BANK_TOKEN_RE.test(token)) return undefined;
  const q = db_
    .select()
    .from(bank_change_requests)
    .where(eq(bank_change_requests.token_hash, bank_token_hash(token)));
  const [row] = await (lock ? q.for("update") : q);
  return row;
}

export async function bank_request_confirm(
  tx: DbOrTx,
  id: string,
  now = new Date()
) {
  await tx
    .update(bank_change_requests)
    .set({ confirmed_at: now.toISOString() })
    .where(eq(bank_change_requests.id, id));
}

export async function bank_request_get(db_: DbOrTx, id: string) {
  const [row] = await db_
    .select()
    .from(bank_change_requests)
    .where(eq(bank_change_requests.id, id));
  return row;
}
