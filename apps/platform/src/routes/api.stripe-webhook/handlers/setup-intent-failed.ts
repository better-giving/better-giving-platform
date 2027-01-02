import { donation_error as email } from "emails";
import type Stripe from "stripe";
import { from_full } from "@/helpers/name";
import { type IMetadata, stripe_error_reason } from "@/stripe";
import { send_email } from "$/email";
import { donation_get } from "$/pg/queries/donation";

export async function handle_setup_intent_failed(
  data: Stripe.SetupIntentSetupFailedEvent.Data
) {
  const meta = data.object.metadata as IMetadata | null;
  if (!meta) throw new Error("missing setup intent metadata");

  const order = await donation_get(meta.order_id);
  if (!order) throw new Error(`Order ${meta.order_id} not found`);

  const err = data.object.last_setup_error;
  if (err?.type === "card_error") return; // already handled in frontend

  const x: email.IData = {
    recipient_name: order.to_name,
    donor_first_name: from_full(order.from_name).fn ?? "Donor",
    reason: stripe_error_reason(err) ?? "Our payment processor gave no reason.",
    reference: data.object.id,
  };
  const { node, subject } = email.template(x);

  // `meta` only carries the order id — the donor's address is on the order row
  await send_email({ node, subject, to: [order.from_email] });
}
