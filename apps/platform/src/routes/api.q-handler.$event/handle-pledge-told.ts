import { donation_transfer_notif } from "emails";
import { href } from "react-router";
import type { IPledgeToldPayload } from "@/queue";
import { send_email_or_throw } from "$/email";
import { base_url } from "$/env";
import { pledge_get } from "$/partner/pledge";
import { campaign_by_id } from "$/pg/queries/campaign";
import { donation_get } from "$/pg/queries/donation";
import type { DbOrTx } from "$/pg/queries/helpers";
import { to_staff } from "$/staff-mail";

const usd = (minor: number) => (minor / 100).toFixed(2);

/** tells staff a pledged stock, IRA or check gift is on its way */
export async function handle_pledge_told(
  db: DbOrTx,
  { id }: IPledgeToldPayload
) {
  const [row, don] = await Promise.all([pledge_get(db, id), donation_get(id)]);
  // one settled before its mail went has nothing left to expect
  if (!row || don?.status !== "intent") return;
  const { pledge, amount } = row;
  const campaign = don.campaign_id
    ? await campaign_by_id(don.campaign_id)
    : undefined;

  const { node, subject } = donation_transfer_notif.template({
    donation_id: id,
    reference: pledge.reference,
    recipient_name: don.to_name,
    recipient_url: `${base_url}${href("/org/:org", { org: don.to_id })}`,
    donor_email: don.from_email,
    donor_name: don.from_name,
    campaign_name: campaign?.name,
    campaign_url: campaign?.owner_slug
      ? `${base_url}/org/${campaign.owner_slug}/${campaign.slug}`
      : undefined,
    ...(pledge.method === "stock"
      ? { type: "stocks", details: pledge }
      : {
          type: pledge.method,
          details: {
            amount: usd(pledge.amount_minor),
            contribution:
              amount.contribution > 0 ? usd(amount.contribution) : undefined,
            custodian:
              pledge.method === "ira_qcd" ? pledge.custodian : undefined,
          },
        }),
  });
  await send_email_or_throw({ node, ...to_staff("activity", subject) });
}
