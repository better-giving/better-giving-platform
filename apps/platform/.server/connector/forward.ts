import { report_error } from "#/errors/report";
import { site_host } from "../hosting/label";
import { get_site } from "../hosting/registry";
import { unseal } from "../partner/keys";
import type { DbOrTx } from "../pg/queries/helpers";
import { problem } from "./problem";

const PHOTO_LINK_PATH = "/connector/v1/photos/upload-link";
const SITE_TIMEOUT_MS = 25_000;

/** request headers the site is sent, besides the bearer it is given */
const SENT = ["content-type", "accept", "idempotency-key"] as const;
/** answer headers handed back; the rest are the site's own transport */
const RETURNED = ["content-type", "retry-after"] as const;

/** the key a refusal was last reported for, per nonprofit: a caller retrying
 * against a turned-off connection does not report again until staff reconnect
 * (a new key) */
const reported = new Map<number, string>();

const unavailable = (detail: string) =>
  problem(503, "site_unavailable", { detail });

/** A hosted nonprofit's connector request, answered by its own site. null for
 * a nonprofit with no site row: Platform serves it as before. The host is the
 * registry row's alone; the caller's path and query are appended to it. */
export async function forward_if_hosted(
  db: DbOrTx,
  request: Request,
  npo_id: number
): Promise<Response | null> {
  const site = await get_site(db, npo_id);
  if (!site) return null;

  const ready = site.state === "live" && site.ready_at !== null;
  if (!ready || !site.connector_key_sealed) {
    return unavailable(
      "This nonprofit's site is not available yet. Try again once it is set up."
    );
  }

  const url = new URL(request.url);
  // a photo link names an upload page; the site's would send the connector to
  // the site's origin, which it does not draw or post to
  if (url.pathname === PHOTO_LINK_PATH) {
    return problem(404, "unknown_action", {
      detail:
        "Photo upload is not available for this nonprofit through the connector yet.",
    });
  }

  const host = site_host(site.label);
  const target = `https://${host}${url.pathname}${url.search}`;
  const headers = new Headers();
  for (const name of SENT) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  headers.set("authorization", `Bearer ${unseal(site.connector_key_sealed)}`);

  const has_body = request.method !== "GET" && request.method !== "HEAD";
  let res: Response;
  try {
    res = await fetch(target, {
      method: request.method,
      headers,
      body: has_body ? await request.arrayBuffer() : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(SITE_TIMEOUT_MS),
    });
  } catch {
    return problem(502, "site_unavailable", {
      detail: "This nonprofit's site did not answer. Try again in a moment.",
    });
  }

  if (res.status === 401) {
    await res.body?.cancel().catch(() => {});
    if (reported.get(npo_id) !== site.connector_key_sealed) {
      reported.set(npo_id, site.connector_key_sealed);
      report_error(new Error("hosted site refused its connector key"), {
        where: "connector-forward",
        npo_id,
      });
    }
    return problem(502, "site_disconnected", {
      detail:
        "The connection to this nonprofit's site was turned off. Better Giving staff must reconnect it.",
    });
  }

  const out = new Headers({ "cache-control": "no-store" });
  for (const name of RETURNED) {
    const value = res.headers.get(name);
    if (value !== null) out.set(name, value);
  }
  return new Response(res.body, { status: res.status, headers: out });
}
