import { donation_receipt, type IDonor } from "emails";
import type { IDonation } from "@/donations";
import { bank_transfer_name } from "@/donations/helpers";
import { from_full } from "@/helpers/name";
import { send_email_or_throw } from "$/email";
import { build_receipts } from "$/receipt";
import { to_donor } from "$/staff-mail";

/** mails the gift's receipt, then its tip's when it has one */
export const send_receipts = async (d: IDonation) => {
  const donor: IDonor = {
    // bank gifts often come from organizations, whose first word is no greeting
    first_name:
      (bank_transfer_name(d.via)
        ? d.from_name?.trim()
        : from_full(d.from_name).fn) || "Donor",
    full_name: d.from_name?.trim() || "Valued Donor",
    address: [
      d.from_addr_street,
      d.from_addr_city,
      d.from_addr_state,
      d.from_addr_zip_code,
      d.from_addr_country,
    ]
      .map((s) => s?.trim())
      .filter(Boolean)
      .join(", "),
  };
  const receipts = await build_receipts(d, donor);
  for (const x of receipts) {
    const { node, subject } = donation_receipt.template(x);
    const res = await send_email_or_throw({
      node,
      ...to_donor(d.from_email, subject),
    });
    // ids and amounts only: the receipt holds donor PII and can hold the donor's private gift link
    console.info("sent receipt:", res.id, {
      donation_id: d.id,
      currency: x.amount.currency,
      amount: x.amount,
      lines: x.lines.map(({ kind, amount }) => ({
        kind,
        currency: amount.currency,
        value: amount.value,
        value_usd: amount.value_usd,
      })),
    });
  }
  return receipts[0]!.lines[0]!.amount;
};
