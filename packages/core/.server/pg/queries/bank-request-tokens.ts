import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull, lt, or } from "drizzle-orm";
import { bank_change_requests } from "../schema/banking";
import type { DbOrTx } from "./helpers";

// kept apart from `bank-change-requests.ts`: the banking page's filing
// imports that file, and its tests also run in the browser test project,
// where node:crypto doesn't load

type BankRequest = typeof bank_change_requests.$inferSelect;

/** a link token's shape: 32 random bytes, base64url */
export const BANK_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export const bank_token_hash = (token: string) =>
  createHash("sha256").update(token, "utf8").digest("hex");

/** how long a sent link holds off a fresh one, which a replayed application
 * asks for. a send that failed took its token back, so its retry isn't held */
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
