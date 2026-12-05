import { report_error } from "#/errors/report";
import type { IHostedSiteProvisionPayload } from "@/queue";
import {
  HostingOffError,
  hosting_client,
  type IHostingClient,
} from "$/hosting/client";
import { ProvisionError, provision_site } from "$/hosting/provision";
import type { DbOrTx } from "$/pg/queries/helpers";

/**
 * stands up the approved nonprofit's hosted site. every answer is the queue's
 * to read: a return acks, a throw retries.
 *
 * - hosting off by delivery time: acked, nothing written.
 * - no such nonprofit, or no member to hand the site to: reported once and
 *   acked; a retry would find the same thing.
 * - a final hosting refusal: provision has left the row `failed` with its
 *   `last_error`; acked.
 * - a retryable hosting failure, or a live site whose event endpoint is not
 *   ready yet: thrown, so the queue retries on its backoff. provision is
 *   idempotent per attempt, so the retry adopts what hosting already made.
 * - a tenant hosting still reports `creating`: acked; staff's refresh picks it
 *   up, nothing polls.
 */
export async function handle_hosted_site_provision(
  db: DbOrTx,
  p: IHostedSiteProvisionPayload,
  hosting: IHostingClient | null = hosting_client()
) {
  if (!hosting) return;

  let result: Awaited<ReturnType<typeof provision_site>>;
  try {
    result = await provision_site({ db, hosting, npo_id: p.npo_id, by: null });
  } catch (err) {
    if (err instanceof HostingOffError) return;
    if (err instanceof ProvisionError) {
      report_error(err, { npo_id: p.npo_id, during: "hosted site provision" });
      return;
    }
    throw err;
  }

  const { site, ready } = result;
  if (ready || site.state === "failed") return;
  if (site.last_error || site.state === "live") {
    throw new Error(
      `hosted site ${site.label} not ready: ${site.last_error ?? "event endpoint pending"}`
    );
  }
}
