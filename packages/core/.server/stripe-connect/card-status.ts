import Stripe from "stripe";
import { report_degraded } from "@/errors/report";
import {
  connect_ineligibility,
  type TConnectIneligibility,
} from "@/stripe-connect/eligibility";
import {
  connect_status,
  mirror_of,
  type TConnectStatus,
} from "@/stripe-connect/readiness";
import type { INpo } from "../pg/queries/npo";
import { sync_npo_account } from "./sync";

export interface IConnectCardStatus {
  status: TConnectStatus;
  /** why it can never route: the card offers nothing then */
  ineligible?: TConnectIneligibility;
}

/** where the stripe card stands for `npo`, as the banking page reads it */
export async function connect_card_status(
  npo: INpo | undefined
): Promise<IConnectCardStatus> {
  const ineligible = npo && connect_ineligibility(npo);
  // the card offers nothing then, so stripe isn't asked
  if (ineligible) return { status: "not_connected", ineligible };
  return { status: await stripe_status(npo) };
}

async function stripe_status(npo: INpo | undefined): Promise<TConnectStatus> {
  if (!npo?.stripe_account_id) return "not_connected";
  const deauthorized_at = npo.stripe_deauthorized_at;
  if (npo.stripe_synced_at || deauthorized_at) {
    return connect_status(mirror_of(npo), deauthorized_at);
  }
  try {
    const m = await sync_npo_account(npo.id);
    return m === "disconnected" ? m : connect_status(m, null);
  } catch (err) {
    if (!(err instanceof Stripe.errors.StripeError)) throw err;
    report_degraded(err);
    // linked but unread: never "ready", and not the nonprofit's move
    return "pending";
  }
}
