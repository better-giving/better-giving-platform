import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { photo_too_large } from "@/constants/upload";
import { report_error } from "@/errors/report";
import { tenant_fetch } from "../hosting/ingress";
import { site_host } from "../hosting/label";
import { get_site } from "../hosting/registry";
import { seal, unseal } from "../partner/keys";
import type { DbOrTx } from "../pg/queries/helpers";
import { hosted_photo_links } from "../pg/schema/hosted-sites";
import { npos } from "../pg/schema/npo";
import { PHOTO_TYPE_REFUSED, read_upload } from "./photo-file";
import { HOSTED_UPLOAD_TIMEOUT_MS } from "./photo-link-windows";
import { PHOTO_CLAIM_PENDING_MS, PHOTO_LINK_TTL_MS } from "./photo-links";
import type { PhotoResult } from "./photo-page";

const SITE_TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;
/** the site's own link: `/photo/<token>` on its origin, single use */
const SITE_LINK_RE = /^\/photo\/([A-Za-z0-9_-]{16,128})$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

const sha256_hex = (value: string) =>
  createHash("sha256").update(value, "utf8").digest("hex");

/** nonprofits whose site's standing refusal (401, 403, 409) of a photo was
 * reported in this server instance; a saved photo clears the entry */
const refused = new Set<number>();

const GONE: PhotoResult = { page: { state: "gone" }, status: 404 };

/** the site's upload token from its upload-link answer: prefers an explicit
 * `token` field while still refusing an answer whose `url` names another host,
 * and falls back to `/photo/<token>` on the site's own host */
export function site_token_of(
  label: string,
  answer: { url?: unknown; token?: unknown } | null | undefined
): string | null {
  if (!answer) return null;
  const expected_origin = `https://${site_host(label)}`;
  const parsed = typeof answer.url === "string" ? URL.parse(answer.url) : null;
  if (
    answer.url !== undefined &&
    (!parsed || parsed.origin !== expected_origin)
  ) {
    return null;
  }
  if (answer.token !== undefined) {
    return typeof answer.token === "string" && SITE_TOKEN_RE.test(answer.token)
      ? answer.token
      : null;
  }
  if (!parsed) return null;
  return SITE_LINK_RE.exec(parsed.pathname)?.[1] ?? null;
}

/** a Platform link holding the site's token, good for no longer than the
 * site's own link and never past Platform's photo-link window */
export async function issue_hosted_link(
  db: DbOrTx,
  args: {
    npo_id: number;
    site_token: string;
    site_expires_at: string;
    /** the campaign's name from the site, or null when it could not be read */
    campaign_name?: string | null;
    now?: Date;
  }
): Promise<{ token: string; expires_at: string } | null> {
  const now = args.now ?? new Date();
  const site_ms = Date.parse(args.site_expires_at);
  if (Number.isNaN(site_ms)) return null;
  const expires_at = new Date(
    Math.min(site_ms, now.getTime() + PHOTO_LINK_TTL_MS)
  );
  if (expires_at.getTime() <= now.getTime()) return null;
  const token = randomBytes(32).toString("base64url");
  await db.insert(hosted_photo_links).values({
    id: crypto.randomUUID(),
    token_hash: sha256_hex(token),
    npo_id: args.npo_id,
    site_token_sealed: seal(args.site_token),
    campaign_name: args.campaign_name || null,
    expires_at: expires_at.toISOString(),
  });
  return { token, expires_at: expires_at.toISOString() };
}

async function find_link(db: DbOrTx, token: string) {
  if (!TOKEN_RE.test(token)) return null;
  const [row] = await db
    .select({
      id: hosted_photo_links.id,
      npo_id: hosted_photo_links.npo_id,
      name: sql<string>`coalesce(${hosted_photo_links.campaign_name}, ${npos.name})`,
      site_token_sealed: hosted_photo_links.site_token_sealed,
      expires_at: hosted_photo_links.expires_at,
      used_at: hosted_photo_links.used_at,
      saved_at: hosted_photo_links.saved_at,
    })
    .from(hosted_photo_links)
    .innerJoin(npos, eq(npos.id, hosted_photo_links.npo_id))
    .where(eq(hosted_photo_links.token_hash, sha256_hex(token)));
  return row ?? null;
}

type Link = NonNullable<Awaited<ReturnType<typeof find_link>>>;

const is_live = (link: Link, now = new Date()) =>
  link.used_at === null && new Date(link.expires_at) > now;

/** a link that is not live: the save it made, a save another post still has
 * in flight, else the one shape of gone */
const spent = (link: Link, now = new Date()): PhotoResult => {
  if (link.saved_at) {
    return {
      page: { state: "saved", campaign: link.name, photo: null },
      status: 200,
    };
  }
  const claimed = link.used_at ? new Date(link.used_at).getTime() : null;
  if (
    claimed !== null &&
    now.getTime() - claimed < PHOTO_CLAIM_PENDING_MS &&
    new Date(link.expires_at) > now
  ) {
    return { page: { state: "unknown", campaign: link.name }, status: 409 };
  }
  return GONE;
};

/** what the page shows for a hosted link; null when `token` is not one */
export async function read_hosted_photo_page(
  db: DbOrTx,
  token: string
): Promise<PhotoResult | null> {
  const link = await find_link(db, token);
  if (!link) return null;
  if (!is_live(link)) return spent(link);
  return { page: { state: "ready", campaign: link.name }, status: 200 };
}

/** the single atomic claim: of concurrent posts, one gets the link */
async function claim(db: DbOrTx, id: string, now: Date) {
  const rows = await db
    .update(hosted_photo_links)
    .set({ used_at: now.toISOString() })
    .where(
      and(
        eq(hosted_photo_links.id, id),
        isNull(hosted_photo_links.used_at),
        gt(hosted_photo_links.expires_at, now.toISOString())
      )
    )
    .returning({ id: hosted_photo_links.id });
  return rows.length === 1;
}

const reopen = (db: DbOrTx, id: string) =>
  db
    .update(hosted_photo_links)
    .set({ used_at: null })
    .where(eq(hosted_photo_links.id, id))
    .catch(() => undefined);

/** the photo posted to a hosted link, passed to the site's own photo endpoint
 * with the site's token; null when `token` is not a hosted link. the site
 * keeps the photo, and its answer is what the page shows */
export async function save_hosted_photo(
  db: DbOrTx,
  request: Request,
  token: string
): Promise<PhotoResult | null> {
  const link = await find_link(db, token);
  if (!link) return null;
  if (!is_live(link)) return spent(link);
  const ready = (status: number, error: string): PhotoResult => ({
    page: { state: "ready", campaign: link.name, error },
    status,
  });

  const upload = await read_upload(request);
  if (!upload.ok) return ready(upload.status, upload.error);
  if (!(await claim(db, link.id, new Date()))) {
    return spent((await find_link(db, token)) ?? link);
  }

  const site = await get_site(db, link.npo_id);
  const failed: PhotoResult = {
    page: { state: "failed", campaign: link.name },
    status: 500,
  };
  if (!site) {
    await reopen(db, link.id);
    return failed;
  }

  const form = new FormData();
  // sent as the type its bytes were checked to be: a browser may leave it blank
  form.set(
    "file",
    new File([upload.file], upload.file.name, { type: upload.type }),
    upload.file.name
  );
  let res: Response;
  try {
    res = await tenant_fetch(site.label, "/photo", {
      method: "POST",
      headers: {
        authorization: `Bearer ${unseal(link.site_token_sealed)}`,
      },
      body: form,
      redirect: "error",
      signal: AbortSignal.timeout(HOSTED_UPLOAD_TIMEOUT_MS),
    });
  } catch (err) {
    // the link id, never the token: the token is the credential
    report_error(err, { where: "hosted photo upload", link: link.id });
    // the site may have taken the photo and spent its link before the answer
    // was lost, so the link stays claimed and the page says it may have landed
    return {
      page: { state: "unknown", campaign: link.name },
      status: 500,
    };
  }
  await res.body?.cancel().catch(() => undefined);

  if (res.ok) {
    refused.delete(link.npo_id);
    await db
      .update(hosted_photo_links)
      .set({ saved_at: new Date().toISOString() })
      .where(eq(hosted_photo_links.id, link.id))
      // the site has the photo whether or not this record lands
      .catch(() => undefined);
    return {
      page: { state: "saved", campaign: link.name, photo: null },
      status: 200,
    };
  }
  // the site's words are never relayed: each refusal reads as the classic
  // page's message for it, and only a used or expired link reads as expired
  if (res.status === 413) {
    await reopen(db, link.id);
    return ready(413, photo_too_large);
  }
  if (res.status === 400 || res.status === 415 || res.status === 422) {
    await reopen(db, link.id);
    return ready(415, PHOTO_TYPE_REFUSED);
  }
  if (res.status === 404 || res.status === 410) {
    // a definite answer: a reload must not read it as a save in flight
    await db
      .update(hosted_photo_links)
      .set({ expires_at: new Date().toISOString() })
      .where(eq(hosted_photo_links.id, link.id))
      .catch(() => undefined);
    return GONE;
  }
  // a site that keeps turning photos away for its own reasons is reported once
  // per instance per nonprofit, not on every retry
  const standing =
    res.status === 401 || res.status === 403 || res.status === 409;
  if (!standing || !refused.has(link.npo_id)) {
    if (standing) refused.add(link.npo_id);
    report_error(new Error(`hosted site answered ${res.status} to a photo`), {
      where: "hosted photo upload",
      link: link.id,
      npo_id: link.npo_id,
      status: res.status,
    });
  }
  if (res.status >= 500) {
    // a gateway can fail after the site stored the photo and spent its link, so
    // this reads as the timeout does: claimed, and the photo may have landed
    return { page: { state: "unknown", campaign: link.name }, status: 500 };
  }
  // a refusal that says nothing about the photo or the link (key turned off,
  // conflict, rate limit): the link stays usable
  await reopen(db, link.id);
  return failed;
}
