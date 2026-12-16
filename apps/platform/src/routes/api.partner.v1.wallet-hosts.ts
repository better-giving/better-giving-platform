import * as v from "valibot";
import { resp } from "@/helpers/https";
import { open_key, partner_route } from "$/partner/gate";
import { problem } from "$/partner/problem";
import {
  list_wallet_hosts,
  MAX_WALLET_HOSTS_LISTED,
  put_wallet_hosts,
} from "$/partner/wallet-hosts";
import { db } from "$/pg/db";
import type { Route } from "./+types/api.partner.v1.wallet-hosts";

const NO_STORE = { "cache-control": "no-store" };

const Body = v.object({
  hosts: v.pipe(
    v.array(v.pipe(v.string(), v.maxLength(253 + 64))),
    v.maxLength(MAX_WALLET_HOSTS_LISTED)
  ),
});

export const loader = partner_route(
  async ({ request, context }: Route.LoaderArgs) => {
    const live = await open_key(db, request, "list_write", context);
    if (live instanceof Response) return live;
    const hosts = await list_wallet_hosts(db, live.npo_id);
    return resp.json({ hosts }, 200, NO_STORE);
  }
);

/** registration on Stripe happens off this request: the answer is each
 * row's current state, and the partner-events cron's writer completes it */
export const action = partner_route(
  async ({ request, context }: Route.ActionArgs) => {
    if (request.method !== "PUT") return problem("not_found");
    const live = await open_key(db, request, "list_write", context);
    if (live instanceof Response) return live;

    const raw = await request.json().catch(() => undefined);
    const parsed = v.safeParse(Body, raw);
    if (!parsed.success) {
      return problem("invalid_request", {
        errors: parsed.issues.map((i) => ({
          path: v.getDotPath(i) ?? "",
          message: i.message,
        })),
      });
    }
    const put = await put_wallet_hosts(db, live.npo_id, parsed.output.hosts);
    if (!put.ok) return problem("invalid_request", { errors: put.errors });
    return resp.json({ hosts: put.rows }, 200, NO_STORE);
  }
);
