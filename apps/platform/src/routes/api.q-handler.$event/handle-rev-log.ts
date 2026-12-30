import { tip_notif } from "emails";
import { to_pretty_utc } from "@/helpers/date";
import { to_amount } from "@/helpers/email";
import type { ITipReceivedPayload } from "@/queue";
import { send_email_or_throw } from "$/email";
import { partner_usd_by_rev_log } from "$/pg/queries/partner-payment";
import { to_staff } from "$/staff-mail";

// emitter already filters for tip-only — no guards needed here
export async function handle_tip_received(data: ITipReceivedPayload) {
  const { denom, input, input_usd } = data.type_tip;
  const partner_usd =
    denom !== "USD" ? await partner_usd_by_rev_log(data.id) : null;
  const { node, subject } = tip_notif.template({
    id: data.id,
    date: to_pretty_utc(data.date),
    amount: to_amount(input, partner_usd ? partner_usd.tip : input_usd, denom),
    to_name: data.npo_name,
    to_id: data.npo_id.toString(),
    is_recurring: data.is_recurring,
  });

  const res = await send_email_or_throw({
    node,
    ...to_staff("activity", subject),
  });
  console.info("sent tip notif email:", res);
}
