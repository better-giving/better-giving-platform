import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { and, desc, eq, gt, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { app } from "../env";
import type { DbOrTx } from "../pg/queries/helpers";
import { site_bank_codes } from "../pg/schema/hosted-sites";
import { type ISiteSession, read_site_session } from "./session";

/** the second check before a bank-detail change, for a person signed in
 * through a site: a 6-digit code emailed to them, good for ten minutes, and
 * for one change. five wrong tries kill that code, and a new one cannot be
 * sent for thirty seconds after the last. every rule lives in one statement
 * on the row, so two requests at once cannot get past a limit */

export const CODE_TTL_MS = 10 * 60_000;
export const RESEND_MS = 30_000;
export const MAX_WRONG = 5;
/** how long a verified code keeps the form open before it is spent */
export const UNLOCK_MS = 30 * 60_000;

/** keyed, so a copy of the table cannot be run against all million codes */
const hash_of = (id: string, code: string) =>
  createHmac("sha256", app.api_encryption_key)
    .update(`${id}:${code}`)
    .digest("hex");

const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

const iso = (d: Date) => d.toISOString();

export type Sent =
  | { sent: true; wait_s: number }
  /** a code went out less than thirty seconds ago; this many seconds to go */
  | { sent: false; wait_s: number };

/** emails a new code, unless one went out in the last thirty seconds. `mail`
 * is handed the code and nothing else records it */
export async function send_code(
  db: DbOrTx,
  args: {
    session_id: string;
    mail: (code: string) => Promise<void>;
    now?: Date;
  }
): Promise<Sent> {
  const now = args.now ?? new Date();
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const id = crypto.randomUUID();
  const cut = iso(new Date(now.getTime() - RESEND_MS));
  // the check and the insert run under one lock per session, so two sends at
  // once (two tabs, a reload over a press) make one code
  const made = await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext('site_bank_code'), hashtext(${args.session_id}))`
    );
    return tx.execute(sql`
      insert into site_bank_codes (id, session_id, code_hash, sent_at, expires_at)
      select ${id}, ${args.session_id}, ${hash_of(id, code)}, ${iso(now)}::timestamptz,
             ${iso(new Date(now.getTime() + CODE_TTL_MS))}::timestamptz
      where not exists (
        select 1 from site_bank_codes
        where session_id = ${args.session_id} and sent_at > ${cut}::timestamptz
      )
      returning id`);
  });
  if (made.rows.length === 0) {
    const [last] = await db
      .select({ sent_at: site_bank_codes.sent_at })
      .from(site_bank_codes)
      .where(eq(site_bank_codes.session_id, args.session_id))
      .orderBy(desc(site_bank_codes.sent_at))
      .limit(1);
    const elapsed = last ? now.getTime() - new Date(last.sent_at).getTime() : 0;
    return {
      sent: false,
      wait_s: Math.max(1, Math.ceil((RESEND_MS - elapsed) / 1000)),
    };
  }
  try {
    await args.mail(code);
  } catch (err) {
    // a code that never went out is not one: it must not start the wait or
    // count as the newest
    await db.delete(site_bank_codes).where(eq(site_bank_codes.id, id));
    throw err;
  }
  return { sent: true, wait_s: RESEND_MS / 1000 };
}

export type Verified =
  | { state: "ok" }
  | { state: "wrong"; tries_left: number }
  | { state: "expired" }
  | { state: "too_many" }
  | { state: "none" };

/** checks a submitted code against the session's newest one */
export async function verify_code(
  db: DbOrTx,
  args: { session_id: string; code: string; now?: Date }
): Promise<Verified> {
  const now = args.now ?? new Date();
  const [row] = await db
    .select()
    .from(site_bank_codes)
    .where(eq(site_bank_codes.session_id, args.session_id))
    .orderBy(desc(site_bank_codes.sent_at))
    .limit(1);
  if (!row) return { state: "none" };
  const matches = same(hash_of(row.id, args.code.trim()), row.code_hash);
  // a code that already opened the form answers only to itself
  if (row.verified_at) {
    if (!matches) return { state: "none" };
    // a code already used, or opened long ago, is spent: say so and a new one
    // goes out, as for an expired code
    const open =
      !row.spent_at &&
      new Date(row.verified_at).getTime() > now.getTime() - UNLOCK_MS;
    return open ? { state: "ok" } : { state: "expired" };
  }
  if (new Date(row.expires_at) <= now) return { state: "expired" };
  if (row.wrong_tries >= MAX_WRONG) return { state: "too_many" };

  const live = and(
    eq(site_bank_codes.id, row.id),
    isNull(site_bank_codes.verified_at),
    gt(site_bank_codes.expires_at, iso(now)),
    lt(site_bank_codes.wrong_tries, MAX_WRONG)
  );
  if (matches) {
    const [won] = await db
      .update(site_bank_codes)
      .set({ verified_at: iso(now) })
      .where(live)
      .returning({ id: site_bank_codes.id });
    if (won) return { state: "ok" };
  } else {
    const [lost] = await db
      .update(site_bank_codes)
      .set({ wrong_tries: sql`${site_bank_codes.wrong_tries} + 1` })
      .where(live)
      .returning({ tries: site_bank_codes.wrong_tries });
    if (lost) {
      return lost.tries >= MAX_WRONG
        ? { state: "too_many" }
        : { state: "wrong", tries_left: MAX_WRONG - lost.tries };
    }
  }
  // the row changed under this request (expired, locked or opened by another)
  return verify_code(db, args);
}

/** whether a verified, unspent code is holding the form open */
export async function is_unlocked(
  db: DbOrTx,
  session_id: string,
  now = new Date()
): Promise<boolean> {
  const [row] = await db
    .select({ id: site_bank_codes.id })
    .from(site_bank_codes)
    .where(
      and(
        eq(site_bank_codes.session_id, session_id),
        isNotNull(site_bank_codes.verified_at),
        isNull(site_bank_codes.spent_at),
        gt(
          site_bank_codes.verified_at,
          iso(new Date(now.getTime() - UNLOCK_MS))
        )
      )
    )
    .limit(1);
  return row !== undefined;
}

/** the person a hosted site's session stands for, when a route outside the
 * admin layout is called from one of the site's pages, and whether their
 * emailed code is verified. reading it spends nothing: the unlock stays for the
 * banking post that spends it. null with no live session for a listed person
 * with money access (`read_site_session`'s rule) */
export async function site_caller(
  db: DbOrTx,
  request: Request,
  now = new Date()
): Promise<{ site: ISiteSession; unlocked: boolean } | null> {
  const site = await read_site_session(db, request, now);
  if (!site) return null;
  return { site, unlocked: await is_unlocked(db, site.id, now) };
}

/** spends the open code for one change. true once, then false */
export async function consume_unlock(
  db: DbOrTx,
  session_id: string,
  now = new Date()
): Promise<boolean> {
  const spent = await db
    .update(site_bank_codes)
    .set({ spent_at: iso(now) })
    .where(
      and(
        eq(site_bank_codes.session_id, session_id),
        isNotNull(site_bank_codes.verified_at),
        isNull(site_bank_codes.spent_at),
        gt(
          site_bank_codes.verified_at,
          iso(new Date(now.getTime() - UNLOCK_MS))
        )
      )
    )
    .returning({ id: site_bank_codes.id });
  return spent.length > 0;
}

export interface ICodeStep {
  state: "ask" | "too_many";
  /** a code was sent and is still good: nothing needs sending */
  live: boolean;
  /** seconds until another code may be sent; 0 when one may */
  wait_s: number;
}

/** what the code step shows a session that is not unlocked */
export async function step_of(
  db: DbOrTx,
  session_id: string,
  now = new Date()
): Promise<ICodeStep> {
  const [row] = await db
    .select()
    .from(site_bank_codes)
    .where(eq(site_bank_codes.session_id, session_id))
    .orderBy(desc(site_bank_codes.sent_at))
    .limit(1);
  if (!row) return { state: "ask", live: false, wait_s: 0 };
  const wait = Math.ceil(
    (RESEND_MS - (now.getTime() - new Date(row.sent_at).getTime())) / 1000
  );
  const live = new Date(row.expires_at) > now;
  return {
    state: live && row.wrong_tries >= MAX_WRONG ? "too_many" : "ask",
    // a code that has opened the form is not one in hand
    live: live && !row.verified_at,
    wait_s: Math.max(0, wait),
  };
}
