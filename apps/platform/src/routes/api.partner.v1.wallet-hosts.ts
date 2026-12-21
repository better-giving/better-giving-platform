import type Stripe from "stripe";
import * as v from "valibot";
import { report_error } from "#/errors/report";
import { resp } from "@/helpers/https";
import { stripe } from "$/kit/stripe";
import { open_key, partner_route } from "$/partner/gate";
import { problem } from "$/partner/problem";
import {
  type IPmdClient,
  list_wallet_hosts,
  MAX_WALLET_HOSTS_LISTED,
  put_wallet_hosts,
  register_wallet_hosts,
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

/** Stripe calls made while a partner waits on the put: a short timeout and one
 * retry, so a slow Stripe leaves the host to the cron instead of holding the
 * request for the sdk's 80 s timeout and its retries */
const INLINE: Stripe.RequestOptions = { timeout: 5_000, maxNetworkRetries: 1 };
const inline_pmd: IPmdClient = {
  list: (p) => stripe.paymentMethodDomains.list(p, INLINE),
  create: (p) => stripe.paymentMethodDomains.create(p, INLINE),
  update: (id, p) => stripe.paymentMethodDomains.update(id, p, INLINE),
};

/** the hosts the put marked due are settled on Stripe before it answers, so
 * the rows carry their wallets. a host Stripe doesn't settle now stays due,
 * and the partner-events cron's writer completes it. once the put has
 * committed the answer is a 200, whatever registering does */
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
    const hosts = await register_wallet_hosts(db, inline_pmd, put.due)
      .then(() => list_wallet_hosts(db, live.npo_id))
      .catch((err) => {
        report_error(err, {
          where: "partner-wallet-hosts-put",
          npo_id: live.npo_id,
        });
        return put.rows;
      });
    return resp.json({ hosts }, 200, NO_STORE);
  }
);
