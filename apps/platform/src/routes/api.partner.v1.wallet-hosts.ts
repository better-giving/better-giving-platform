import * as v from "valibot";
import { resp } from "@/helpers/https";
import { stripe } from "$/kit/stripe";
import { open_key, partner_route } from "$/partner/gate";
import { problem, provider_error } from "$/partner/problem";
import {
  list_wallet_hosts,
  MAX_WALLET_HOSTS_LISTED,
  put_wallet_hosts,
  register_wallet_hosts,
} from "$/partner/wallet-hosts";
import { db } from "$/pg/db";
import type { Route } from "./+types/api.partner.v1.wallet-hosts";

const NO_STORE = { "cache-control": "no-store" };

const WALLETS_FAILED =
  "Your hosts are saved, but updating their wallets failed. Send the same list again later.";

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

/** a put settles the hosts it marked due on Stripe before it answers, so the
 * rows carry their wallets. a host still backing off or claimed elsewhere is
 * skipped and answers its current state (`registering` while it has no
 * domain). a Stripe call that fails or is rate limited ends the run; the list
 * stays saved and the 502 says to send it again later */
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
    if (put.due.length === 0) {
      return resp.json({ hosts: put.rows }, 200, NO_STORE);
    }
    const ok = await register_wallet_hosts(
      db,
      stripe.paymentMethodDomains,
      put.due
    );
    if (!ok) return provider_error(502, WALLETS_FAILED);
    const hosts = await list_wallet_hosts(db, live.npo_id);
    return resp.json({ hosts }, 200, NO_STORE);
  }
);
