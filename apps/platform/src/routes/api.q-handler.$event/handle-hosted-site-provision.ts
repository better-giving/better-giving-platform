import { report_error } from "@/errors/report";
import type { IAttempt, IHostedSiteProvisionPayload } from "@/queue";
import { hosting_client, type IHostingClient } from "$/hosting/client";
import {
  ProvisionError,
  provision_site,
  send_welcome,
} from "$/hosting/provision";
import { stripe } from "$/kit/stripe";
import type { IPmdClient } from "$/partner/wallet-hosts";
import type { DbOrTx } from "$/pg/queries/helpers";
import { is_held_shut } from "$/pg/queries/npo-access";

/**
 * stands up the approved nonprofit's hosted site. every answer is the queue's
 * to read: a return acks, a throw retries.
 *
 * - hosting off by delivery time: acked, nothing written. a nonprofit accepted
 *   with a site stays shut without one, so that is reported for staff.
 * - ready: the applicant gets the welcome email once, with their own join link
 *   when they have one, and each other member with a join link gets their own
 *   copy with their own link. a site not from an application, or already
 *   welcomed, sends only those. a refused send is thrown, and the retry finds
 *   the site ready and sends only what was not sent.
 * - no such nonprofit, no member to hand the site to, or no email to notify:
 *   reported once and acked; a retry would find the same thing.
 * - a final hosting refusal: provision has left the row `failed` with its
 *   `last_error`; reported and acked.
 * - a retryable hosting failure, or a live site whose event endpoint is not
 *   ready yet: thrown, so the queue retries on its backoff. provision is
 *   idempotent per attempt, so the retry adopts what hosting already made.
 *   the last attempt reports instead of throwing, so the failure is seen
 *   rather than parked in the dead-letter queue.
 * - a tenant hosting still reports `creating`: thrown like a retryable
 *   answer, since hosting sends Platform no callback when creation finishes.
 *   the retries run on the queue's backoff (45 s, 5 min, 30 min and 2 h);
 *   the last attempt reports it with the npo id.
 */
export async function handle_hosted_site_provision(
  db: DbOrTx,
  p: IHostedSiteProvisionPayload,
  attempt: IAttempt = { last: false },
  hosting: IHostingClient | null = hosting_client(),
  wallet_domains: IPmdClient = stripe.paymentMethodDomains
) {
  if (!hosting) {
    if (await is_held_shut(db, p.npo_id)) {
      report_error(new Error("hosting is off for an accepted nonprofit"), {
        npo_id: p.npo_id,
        during: "hosted site provision",
      });
    }
    return;
  }

  let result: Awaited<ReturnType<typeof provision_site>>;
  try {
    result = await provision_site({
      db,
      hosting,
      npo_id: p.npo_id,
      by: null,
      wallet_domains,
    });
  } catch (err) {
    if (err instanceof ProvisionError) {
      report_error(err, { npo_id: p.npo_id, during: "hosted site provision" });
      return;
    }
    throw err;
  }

  const { site, ready } = result;
  if (ready) return send_welcome(db, p.npo_id);
  const ctx = { npo_id: p.npo_id, during: "hosted site provision" };
  if (site.state === "failed") {
    report_error(new Error(`hosted site ${site.label} failed`), {
      ...ctx,
      last_error: site.last_error,
    });
    return;
  }
  if (site.last_error || site.state === "live" || site.state === "creating") {
    const why = `hosted site ${site.label} not ready: ${site.last_error ?? (site.state === "creating" ? "tenant still creating" : "event endpoint pending")}`;
    // any non-2xx is a qstash retry, and a thrown Response is not reported:
    // only the last attempt reaches error reporting
    if (!attempt.last) throw new Response(why, { status: 503 });
    report_error(new Error(why), ctx);
  }
}
