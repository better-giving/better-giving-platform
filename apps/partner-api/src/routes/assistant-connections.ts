import { connector_app_names } from "@/connector-apps";
import { resp } from "@/helpers/https";
import { list_live_keys } from "$/connector/keys";
import { problem } from "$/partner/problem";
import { db } from "$/pg/db";
import { type IPartnerArgs, partner_route } from "../partner/gate";
import { open_site } from "../partner/site-gate";

const NO_STORE = { "cache-control": "no-store" };

/** the live connections people of the nonprofit gave an AI assistant, newest
 * first. each field is named here, so a column added to the query is not sent
 * until it is listed */
export const loader = partner_route(
  async ({ request, context }: IPartnerArgs) => {
    const open = await open_site(db, request, "read", context);
    if (open instanceof Response) return open;
    const keys = await list_live_keys(db, open.key.npo_id);
    const connections = keys.map((k) => ({
      id: k.id,
      prefix: k.prefix,
      last4: k.last4,
      app: k.app,
      app_name: k.app && connector_app_names[k.app],
      allowed_by: k.allowed_by_name,
      created_at: k.created_at,
      last_used_at: k.last_used_at,
    }));
    return resp.json({ connections }, 200, NO_STORE);
  }
);

export const action = partner_route(async () => problem("not_found"));
