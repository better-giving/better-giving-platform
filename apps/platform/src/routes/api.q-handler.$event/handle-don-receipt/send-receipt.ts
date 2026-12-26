import { donation_receipt, type IDonor } from "emails";
import type { IDonation } from "@/donations";
import { bank_transfer_name } from "@/donations/helpers";
import { PLACEHOLDER_EMAIL } from "@/donations/schema";
import { send_email_or_throw } from "$/email";
import { build_receipt } from "$/receipt";
import { to_staff } from "$/staff-mail";

export const send_receipt = async (d: IDonation) => {
  const donor: IDonor = {
    // bank gifts often come from organizations, whose first word is no greeting
    first_name:
      (bank_transfer_name(d.via) ? d.from_name : d.from_name?.split(" ")[0]) ??
      "Donor",
    full_name: d.from_name ?? "Valued Donor",
    address: [
      d.from_addr_street,
      d.from_addr_city,
      d.from_addr_state,
      d.from_addr_zip_code,
      d.from_addr_country,
    ]
      .filter(Boolean)
      .join(", "),
  };
  const x = await build_receipt(d, donor);

  const { node, subject } = donation_receipt.template(x);
  // a donor whose address never came has the placeholder: staff get the receipt
  const res = await send_email_or_throw({
    node,
    ...(d.from_email === PLACEHOLDER_EMAIL
      ? to_staff("inbox", subject)
      : { subject, to: [d.from_email] }),
  });
  console.info("sent receipt:", res.id, x);
};
