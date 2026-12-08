import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import { SITE_SESSION_COOKIE } from "@/site-pages";
import type { DbOrTx } from "../pg/queries/helpers";
import { site_standing } from "../pg/queries/npo-access";
import { site_sessions } from "../pg/schema/hosted-sites";

/** how long a person stays signed in through a site */
export const SITE_SESSION_HOURS = 12;
export { SITE_SESSION_COOKIE };

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");

export interface ISiteSession {
  /** the row id, the hash of the cookie's token */
  id: string;
  npo_id: number;
  email: string;
}

export async function create_site_session(
  db: DbOrTx,
  args: { npo_id: number; email: string; now?: Date }
): Promise<{ token: string; expires_at: Date }> {
  const now = args.now ?? new Date();
  const token = randomBytes(32).toString("base64url");
  const expires_at = new Date(now.getTime() + SITE_SESSION_HOURS * 3_600_000);
  await db.insert(site_sessions).values({
    id: sha256(token),
    npo_id: args.npo_id,
    email: args.email.toLowerCase(),
    created_at: now.toISOString(),
    expires_at: expires_at.toISOString(),
  });
  return { token, expires_at };
}

export const token_of = (request: Request): string | null => {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === SITE_SESSION_COOKIE) return rest.join("=") || null;
  }
  return null;
};

/** the person signed in through a site, or null. valid only while the row is
 * unexpired, the site is live and its stored list still names the email with
 * money access: a person the site drops, or whose money access it turns off,
 * loses the session on their next request, and the row goes */
export async function read_site_session(
  db: DbOrTx,
  request: Request,
  now = new Date()
): Promise<ISiteSession | null> {
  const token = token_of(request);
  if (!token) return null;
  const id = sha256(token);
  const [row] = await db
    .select()
    .from(site_sessions)
    .where(
      and(
        eq(site_sessions.id, id),
        gt(site_sessions.expires_at, now.toISOString())
      )
    );
  if (!row) return null;
  const standing = await site_standing(db, row.npo_id, row.email);
  // a person the list drops, or whose money access is off, is out for good
  if (!standing.listed) {
    await db.delete(site_sessions).where(eq(site_sessions.id, id));
    return null;
  }
  // a site that is not live (paused, failed, or being repaired) shuts the door
  // only while it is not: the session is kept for when it is live again
  if (!standing.live) return null;
  return { id, npo_id: row.npo_id, email: row.email };
}

export async function delete_site_session(
  db: DbOrTx,
  request: Request
): Promise<void> {
  const token = token_of(request);
  if (token) {
    await db.delete(site_sessions).where(eq(site_sessions.id, sha256(token)));
  }
}

const secure = (url: URL) => (url.protocol === "https:" ? "; Secure" : "");

export const session_cookie = (token: string, expires_at: Date, url: URL) =>
  `${SITE_SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Expires=${expires_at.toUTCString()}${secure(url)}`;

export const clear_session_cookie = (url: URL) =>
  `${SITE_SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure(url)}`;
