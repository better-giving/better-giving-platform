import { report_error } from "#/errors/report";
import { site_host } from "../hosting/label";
import { get_site, type SiteRow } from "../hosting/registry";
import { unseal } from "../partner/keys";
import type { DbOrTx } from "../pg/queries/helpers";
import { issue_hosted_link, site_token_of } from "./hosted-photo";
import { absolute } from "./money";
import { problem } from "./problem";

const SITE_TIMEOUT_MS = 25_000;

/** request headers the site is sent, besides the bearer it is given */
const SENT = ["content-type", "accept", "idempotency-key"] as const;
/** answer headers handed back; the rest are the site's own transport */
const RETURNED = ["content-type", "retry-after"] as const;

/** the key a refusal was last reported for, per nonprofit, in this server
 * instance: a caller retrying
 * against a turned-off connection does not report again until staff reconnect
 * (a new key) */
const reported = new Map<number, string>();

/** nonprofits whose site fault was reported in this server instance */
const faulted = new Set<number>();

/** an unreachable, slow or failing site, once per nonprofit per instance; the
 * caller's answer is the plain one either way */
function report_fault(npo_id: number, status: number | null) {
  if (faulted.has(npo_id)) return;
  faulted.add(npo_id);
  report_error(new Error("hosted site did not serve a connector request"), {
    where: "connector-forward",
    npo_id,
    status,
  });
}

const unavailable = (detail: string) =>
  problem(503, "site_unavailable", { detail });

/** the site's answer to `request`, sent with the site's own key to the host the
 * registry row names. a refused key and an unreachable site are answered here
 * as plain problems, so what comes back is either the site's answer or ours */
async function ask_site(
  site: SiteRow & { connector_key_sealed: string },
  request: Request,
  body: BodyInit | undefined
): Promise<Response> {
  const url = new URL(request.url);
  const headers = new Headers();
  for (const name of SENT) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  headers.set("authorization", `Bearer ${unseal(site.connector_key_sealed)}`);
  let res: Response;
  try {
    res = await fetch(
      `https://${site_host(site.label)}${url.pathname}${url.search}`,
      {
        method: request.method,
        headers,
        body,
        redirect: "error",
        signal: AbortSignal.timeout(SITE_TIMEOUT_MS),
      }
    );
  } catch {
    report_fault(site.npo_id, null);
    return problem(502, "site_unavailable", {
      detail: "This nonprofit's site did not answer. Try again in a moment.",
    });
  }
  if (res.status >= 500) report_fault(site.npo_id, res.status);
  if (res.status !== 401) return res;
  await res.body?.cancel().catch(() => {});
  if (reported.get(site.npo_id) !== site.connector_key_sealed) {
    reported.set(site.npo_id, site.connector_key_sealed);
    report_error(new Error("hosted site refused its connector key"), {
      where: "connector-forward",
      npo_id: site.npo_id,
    });
  }
  return problem(502, "site_disconnected", {
    detail:
      "The connection to this nonprofit's site was turned off. Better Giving staff must reconnect it.",
  });
}

const passed_on = (res: Response) => {
  // a host's own error page (html from an edge in front of a site that is
  // down) is not the contract's problem JSON
  if (res.status >= 500 && !res.headers.get("content-type")?.includes("json")) {
    void res.body?.cancel().catch(() => {});
    return problem(502, "site_unavailable", {
      detail: "This nonprofit's site did not answer. Try again in a moment.",
    });
  }
  const out = new Headers({ "cache-control": "no-store" });
  for (const name of RETURNED) {
    const value = res.headers.get(name);
    if (value !== null) out.set(name, value);
  }
  return new Response(res.body, { status: res.status, headers: out });
};

/** the site's upload link, swapped for one on Platform: the connector posts
 * only to its own origin, so it is given a Platform page whose upload is
 * passed to the site, and the site's token stays here */
async function forward_photo_link(
  db: DbOrTx,
  site: SiteRow & { connector_key_sealed: string },
  request: Request
): Promise<Response> {
  const res = await ask_site(site, request, await request.arrayBuffer());
  if (!res.ok) return passed_on(res);
  const made = (await res.json().catch(() => null)) as {
    url?: unknown;
    expires_at?: unknown;
  } | null;
  const site_token = site_token_of(site.label, made?.url);
  const issued =
    site_token && typeof made?.expires_at === "string"
      ? await issue_hosted_link(db, {
          npo_id: site.npo_id,
          site_token,
          site_expires_at: made.expires_at,
        })
      : null;
  if (!issued) {
    return problem(502, "site_unavailable", {
      detail: "This nonprofit's site gave no usable upload link. Try again.",
    });
  }
  return Response.json(
    {
      url: absolute(`/photo-upload/${issued.token}`),
      expires_at: issued.expires_at,
    },
    { status: 201, headers: { "cache-control": "no-store" } }
  );
}

/** A hosted nonprofit's connector request, answered by its own site. null for
 * a nonprofit with no site row: Platform serves it as before. The host is the
 * registry row's alone; the caller's path and query are appended to it. */
export async function forward_if_hosted(
  db: DbOrTx,
  request: Request,
  npo_id: number,
  /** the photo upload-link action is the one asking: the route decides this,
   * never a re-match of the path the caller wrote */
  opts: { photo_link?: boolean } = {}
): Promise<Response | null> {
  const site = await get_site(db, npo_id);
  if (!site) return null;

  const ready = site.state === "live" && site.ready_at !== null;
  if (!ready || !site.connector_key_sealed) {
    return unavailable(
      "This nonprofit's site is not available yet. Try again once it is set up."
    );
  }
  const keyed = { ...site, connector_key_sealed: site.connector_key_sealed };

  if (opts.photo_link) {
    return forward_photo_link(db, keyed, request);
  }
  const has_body = request.method !== "GET" && request.method !== "HEAD";
  const res = await ask_site(
    keyed,
    request,
    has_body ? await request.arrayBuffer() : undefined
  );
  return passed_on(res);
}
