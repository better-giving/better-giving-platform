import * as v from "valibot";
import { user_ctx } from "#/.server/auth";
import { resp } from "@/helpers/https";
import {
  HostingError,
  HostingOffError,
  hosting_client,
} from "$/hosting/client";
import { ProvisionError, provision_site } from "$/hosting/provision";
import { list_sites, type SiteRow } from "$/hosting/registry";
import { refresh_all, refresh_site, stop_release } from "$/hosting/sites";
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

const view = (s: SiteRow) => ({
  npo_id: s.npo_id,
  label: s.label,
  state: s.state,
  version: s.version,
  migration: s.migration,
  release_id: s.release_id,
  last_error: s.last_error,
  ready: s.ready_at !== null,
  refreshed_at: s.refreshed_at,
});

/** every site, by label */
export const loader = async () => {
  const sites = await list_sites(db);
  return resp.json({ sites: sites.map(view) }, 200, NO_STORE);
};

function failure(err: unknown): Response {
  if (err instanceof HostingOffError) return refuse(503, err.message);
  if (err instanceof ProvisionError) {
    return refuse(err.code === "no_members" ? 409 : 404, err.message);
  }
  if (err instanceof HostingError) {
    // a retryable failure is worth trying again; a final one is not
    return resp.json(
      { error: err.message, retryable: err.retryable },
      err.retryable ? 503 : 502,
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
  const staff = context.get(user_ctx);

  const raw = await request.json().catch(() => undefined);
  const parsed = v.safeParse(Body, raw);
  if (!parsed.success) return refuse(400, v.summarize(parsed.issues));
  const body = parsed.output;
  const hosting = hosting_client();

  try {
    switch (body.op) {
      case "provision": {
        const r = await provision_site({
          db,
          hosting,
          npo_id: body.npo_id,
          by: staff.id,
        });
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
