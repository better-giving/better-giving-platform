import * as v from "valibot";
import { user_ctx } from "#/.server/auth";
import { report_error } from "#/errors/report";
import { resp } from "@/helpers/https";
import {
  HostingError,
  hosting_client,
  hosting_off_reason,
  type IHostingClient,
} from "$/hosting/client";
import {
  ProvisionError,
  provision_site,
  send_welcome,
} from "$/hosting/provision";
import { list_sites, type SiteRow } from "$/hosting/registry";
import { refresh_all, refresh_site, stop_release } from "$/hosting/sites";
import { stripe } from "$/kit/stripe";
import { db } from "$/pg/db";
import type { Route } from "./+types/platform.hosted-sites";

// staff-only by the platform layout's `auth_mdlwr, admin_mdlwr`, which
// react-router runs for this resource route as for any child of it

const NO_STORE = { "cache-control": "no-store" };

const npo_id = v.pipe(v.number(), v.integer(), v.minValue(1));

const Body = v.variant("op", [
  v.object({ op: v.literal("provision"), npo_id }),
  v.object({ op: v.literal("refresh"), npo_id }),
  v.object({ op: v.literal("refresh_all") }),
  v.object({
    op: v.literal("stop_release"),
    release_id: v.pipe(v.string(), v.minLength(1), v.maxLength(200)),
  }),
]);

const refuse = (status: number, message: string) =>
  resp.json({ error: message }, status, NO_STORE);

/** react-router's action origin check skips resource routes, and the session
 * cookie is SameSite=Lax, so a tenant page on a sibling subdomain can post here
 * with staff's session. a JSON body forces a CORS preflight, which gets no
 * allow; the origin check refuses what a preflight would not stop */
function cross_origin_refusal(request: Request): Response | null {
  const type = request.headers.get("content-type") ?? "";
  if (type.split(";")[0].trim().toLowerCase() !== "application/json") {
    return refuse(415, "send the body as application/json");
  }
  const site = request.headers.get("sec-fetch-site");
  const same_origin = site
    ? site === "same-origin"
    : request.headers.get("origin") === new URL(request.url).origin;
  return same_origin ? null : refuse(403, "only this site may post here");
}

/** `ready` means the site is live and its event endpoint's test passed */
const view = (s: SiteRow) => ({
  npo_id: s.npo_id,
  label: s.label,
  state: s.state,
  version: s.version,
  migration: s.migration,
  release_id: s.release_id,
  last_error: s.last_error,
  ready: s.state === "live" && s.ready_at !== null,
  refreshed_at: s.refreshed_at,
});

/** every site, by label */
export const loader = async () => {
  const sites = await list_sites(db);
  return resp.json({ sites: sites.map(view) }, 200, NO_STORE);
};

/** `client` with the last HostingError any of its calls threw kept in
 * `caught`: provision_site records a hosting failure on the site and returns
 * it rather than throwing, and the answer still has to carry the failure */
function watched(client: IHostingClient) {
  const seen: { caught: HostingError | null } = { caught: null };
  const proxy = new Proxy(client, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== "function") return value;
      return async (...args: unknown[]) => {
        try {
          return await value.apply(target, args);
        } catch (err) {
          if (err instanceof HostingError) seen.caught = err;
          throw err;
        }
      };
    },
  });
  return { client: proxy, seen };
}

/** a retryable failure is 503, worth trying again. a final one passes
 * through the refusals about the request we sent — 409 a conflict (the label
 * taken), 422 the nonprofit's data refused — and is 502 otherwise: hosting
 * rejecting our token or not knowing what it should is hosting's fault */
function hosting_status(err: HostingError): number {
  if (err.retryable) return 503;
  if (err.status === 409) return 409;
  if (err.status === 400 || err.status === 422) return 422;
  return 502;
}

function failure(err: unknown, extra: Record<string, unknown> = {}): Response {
  if (err instanceof ProvisionError) {
    return refuse(err.code === "no_such_nonprofit" ? 404 : 409, err.message);
  }
  if (err instanceof HostingError) {
    return resp.json(
      { error: err.message, retryable: err.retryable, ...extra },
      hosting_status(err),
      NO_STORE
    );
  }
  throw err;
}

export const action = async ({ request, context }: Route.ActionArgs) => {
  if (request.method !== "POST") {
    return new Response(null, {
      status: 405,
      headers: { allow: "GET, POST", ...NO_STORE },
    });
  }
  const foreign = cross_origin_refusal(request);
  if (foreign) return foreign;
  const staff = context.get(user_ctx);

  const raw = await request.json().catch(() => undefined);
  const parsed = v.safeParse(Body, raw);
  if (!parsed.success) return refuse(400, v.summarize(parsed.issues));
  const body = parsed.output;
  const hosting = hosting_client();
  if (!hosting) return refuse(503, hosting_off_reason());

  try {
    switch (body.op) {
      case "provision": {
        const { client, seen } = watched(hosting);
        const r = await provision_site({
          db,
          hosting: client,
          npo_id: body.npo_id,
          by: staff.id,
          wallet_domains: stripe.paymentMethodDomains,
        });
        // the site is ready either way: provisioning it again sends a mail that
        // was refused, or the join links a repair answered
        if (r.ready) {
          try {
            await send_welcome(db, body.npo_id);
          } catch (err) {
            report_error(err, {
              npo_id: body.npo_id,
              during: "hosted site welcome",
            });
          }
        }
        if (seen.caught && !r.ready) {
          return failure(seen.caught, { site: view(r.site) });
        }
        // failed with nothing thrown: get_tenant found the label held for
        // another nonprofit, or hosting itself reports the tenant failed. the
        // label taken only at put_tenant is a thrown 409, answered above
        if (r.site.state === "failed") {
          return resp.json(
            {
              error: r.site.last_error ?? "hosting reports the site failed",
              site: view(r.site),
            },
            409,
            NO_STORE
          );
        }
        return resp.json({ ...view(r.site), ready: r.ready }, 200, NO_STORE);
      }
      case "refresh": {
        const site = await refresh_site(db, hosting, body.npo_id);
        if (!site) return refuse(404, "this nonprofit has no hosted site");
        return resp.json(view(site), 200, NO_STORE);
      }
      case "refresh_all":
        return resp.json(await refresh_all(db, hosting), 200, NO_STORE);
      case "stop_release": {
        const release = await stop_release(hosting, body.release_id);
        if (!release) return refuse(404, "hosting does not know that release");
        return resp.json(release, 200, NO_STORE);
      }
    }
  } catch (err) {
    return failure(err);
  }
};
