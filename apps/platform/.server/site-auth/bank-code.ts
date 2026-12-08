import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { and, desc, eq, gt, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { site_user_id } from "@/site-pages";
import { app } from "../env";
import type { DbOrTx } from "../pg/queries/helpers";
import { user_reaches_npo } from "../pg/queries/npo-access";
import { site_bank_codes } from "../pg/schema/hosted-sites";
import { read_site_session } from "./session";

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

/** who a route outside the admin layout answers to when the bank form calls
 * it (the Wise lookups, the statement upload). the layout's rule, so the form
 * and the banking post agree on who is acting: an account that reaches the
 * page's nonprofit goes as itself, and otherwise a live site session for that
 * nonprofit does, as the stand-in user it is there. `page_npo` is the page the
 * call came from (`page_npo_of`): a page that is not an admin page is no page of
 * the site's, so an account acts there, and with nothing to go by the site's
 * own nonprofit stands in for it. a site caller also says whether its emailed
 * code is verified. reading that spends nothing: the banking post that files
 * the account spends it. null when neither is there */
export async function bank_form_caller(
  db: DbOrTx,
  request: Request,
  user: { id: string; role?: string | null } | undefined,
  page_npo: number | null | undefined,
  now = new Date()
): Promise<
  | { who: "account"; id: string }
  | {
      who: "site";
      id: string;
      unlocked: boolean;
      /** the session's row, which the code is spent against */
      session_id: string;
      npo_id: number;
      email: string;
    }
  | null
> {
  // null with no site cookie, and no query then
  const site = await read_site_session(db, request, now);
  if (!site) return user ? { who: "account", id: user.id } : null;
  if (user && page_npo === null) return { who: "account", id: user.id };
  const target = page_npo ?? site.npo_id;
  if (
    user &&
    (user.role === "admin" ||
      // a site session for another nonprofit is no use on this page
      site.npo_id !== target ||
      (await user_reaches_npo(db, user.id, target)))
  ) {
    return { who: "account", id: user.id };
  }
  return {
    who: "site",
    id: site_user_id(site),
    unlocked: await is_unlocked(db, site.id, now),
    session_id: site.id,
    npo_id: site.npo_id,
    email: site.email,
  };
}

/** the one code a request spent, and the stamp it spent it with */
export interface IClaim {
  id: string;
  at: string;
}

/** spends the open code for one change and says which one it was: the claim
 * once, then null */
export async function consume_unlock(
  db: DbOrTx,
  session_id: string,
  now = new Date()
): Promise<IClaim | null> {
  const open = and(
    eq(site_bank_codes.session_id, session_id),
    isNotNull(site_bank_codes.verified_at),
    isNull(site_bank_codes.spent_at),
    gt(site_bank_codes.verified_at, iso(new Date(now.getTime() - UNLOCK_MS)))
  );
  // exactly one code, so the refund of a claim gives back everything it spent.
  // the update names the row it picked and still needs it unspent, so of two
  // requests picking the same one only one wins; the loser picks again
  for (let attempt = 0; attempt < 3; attempt++) {
    const [pick] = await db
      .select({ id: site_bank_codes.id })
      .from(site_bank_codes)
      .where(open)
      .orderBy(site_bank_codes.verified_at, site_bank_codes.id)
      .limit(1);
    if (!pick) return null;
    const [won] = await db
      .update(site_bank_codes)
      .set({ spent_at: iso(now) })
      .where(and(open, eq(site_bank_codes.id, pick.id)))
      .returning({ id: site_bank_codes.id });
    if (won) return { id: won.id, at: iso(now) };
  }
  return null;
}

/** gives back the code a request claimed, for a change that did not happen, so
 * a refused or no-op post costs the member nothing. only that row, and only
 * while it still carries that claim's stamp and its window is open: a code
 * another request has since spent, claimed again or let expire stays as it is */
export async function release_unlock(
  db: DbOrTx,
  claim: IClaim,
  now = new Date()
): Promise<boolean> {
  const back = await db
    .update(site_bank_codes)
    .set({ spent_at: null })
    .where(
      and(
        eq(site_bank_codes.id, claim.id),
        eq(site_bank_codes.spent_at, claim.at),
        isNotNull(site_bank_codes.verified_at),
        gt(
          site_bank_codes.verified_at,
          iso(new Date(now.getTime() - UNLOCK_MS))
        )
      )
    )
    .returning({ id: site_bank_codes.id });
  return back.length > 0;
}

/** the two banking posts a bank account's own pages make: Set Default is a post
 * to the account's page, Delete a delete to its `/delete`. anything else under
 * banking is not one of them */
export function bank_post_of(
  npo_id: number,
  pathname: string
): { kind: "default" | "delete"; bank_id: string } | null {
  const m = pathname.match(
    new RegExp(`^/admin/${npo_id}/banking/(\\d{1,18})(/delete)?/?$`)
  );
  return m ? { kind: m[2] ? "delete" : "default", bank_id: m[1] } : null;
}

/** what a person was doing when the code step stopped them, so the page can
 * finish it once the code is in: a Set Default or Delete of one bank account,
 * or connecting Stripe. signed for this session and good while its code could
 * be, so a link made up by someone else finishes nothing */
const FINISH_RE = /^(?:(?:default|delete):\d{1,18}|stripe|stripe-replace)$/;
const finish_mac = (session_id: string, intent: string, exp: number) =>
  createHmac("sha256", app.api_encryption_key)
    .update(`finish:${session_id}:${intent}:${exp}`)
    .digest("base64url");

export function sign_finish(
  session_id: string,
  intent: string,
  now = new Date()
): string {
  const exp = now.getTime() + UNLOCK_MS;
  return `${intent}~${exp}~${finish_mac(session_id, intent, exp)}`;
}

export function read_finish(
  session_id: string,
  token: string | null,
  now = new Date()
): string | null {
  const [intent, exp_raw, mac] = (token ?? "").split("~");
  const exp = Number(exp_raw);
  if (!intent || !mac || !FINISH_RE.test(intent) || !(exp > now.getTime())) {
    return null;
  }
  return same(mac, finish_mac(session_id, intent, exp)) ? intent : null;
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
