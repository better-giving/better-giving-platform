import { valibotResolver } from "@hookform/resolvers/valibot";
import { donation_receipt as dr, type IDonor } from "emails";
import { getValidatedFormData } from "remix-hook-form";
import { user_ctx } from "#/.server/auth";
import { dataWithError, redirectWithSuccess } from "#/.server/toast";
import { is_reversed } from "@/donations";
import { bank_transfer_name, no_tax_receipt_reason } from "@/donations/helpers";
import { report_error } from "@/errors/report";
import { resp } from "@/helpers/https";
import { send_email_or_throw } from "$/email";
import { stripe } from "$/kit/stripe";
import { donation_refund_started } from "$/pg/queries/dist";
import { donation_get, receipt_was_sent } from "$/pg/queries/donation";
import { user_get } from "$/pg/queries/user";
import { build_receipts, NpoNotFoundError } from "$/receipt";
import type { Route } from "./+types/route";
import { type FV, schema } from "./schema";

export interface KycLoaderData {
  first_name: string;
  last_name: string;
  email: string;
}

export const loader = async ({ params, context }: Route.LoaderArgs) => {
  const user = context.get(user_ctx);

  const [don, db_user] = await Promise.all([
    donation_get(params.id),
    user_get(user.email),
  ]);
  if (!don) throw resp.status(404);

  if (don.from_email.toLowerCase() !== user.email.toLowerCase()) {
    throw resp.status(403);
  }

  return {
    first_name: db_user?.first_name ?? "",
    last_name: db_user?.last_name ?? "",
    email: user.email,
  } satisfies KycLoaderData;
};

export const action = async ({
  request,
  params,
  context,
}: Route.ActionArgs) => {
  const user = context.get(user_ctx);

  const fv = await getValidatedFormData<FV>(request, valibotResolver(schema));
  if (fv.errors) return fv;

  const don = await donation_get(params.id);
  if (!don) throw resp.status(404);

  if (don.from_email.toLowerCase() !== user.email.toLowerCase()) {
    throw resp.status(403);
  }

  if (is_reversed(don.status)) {
    return dataWithError(
      null,
      "This donation was refunded, so it has no tax receipt to send."
    );
  }

  if (don.status !== "settled") {
    return {
      errors: {
        root: {
          server: {
            type: "value",
            message:
              "We can't resend a tax receipt until this donation settles. Check its status in My donations.",
          },
        },
      },
    };
  }

  const no_receipt = no_tax_receipt_reason(don.via);
  if (no_receipt) {
    return dataWithError(null, no_receipt);
  }

  // a partial stripe refund writes nothing to the donation or its dists, so
  // only the charge knows the full amount no longer stands
  if (don.via.startsWith("stripe") && don.settlement) {
    const refunded = await charge_refunded(don.settlement.id).catch((e) => {
      report_error(e, { donation_id: don.id, during: "resend refund check" });
      return null;
    });
    if (refunded === null) {
      return dataWithError(
        null,
        "We couldn't check this donation's refund status. Please try again."
      );
    }
    if (refunded) {
      return dataWithError(
        null,
        "This donation was partly refunded, so we can't resend its original receipt. Contact support for an updated one."
      );
    }
  }

  // a refund run whose dist reversals didn't all complete leaves the donation
  // settled
  if (await donation_refund_started(don.id)) {
    return dataWithError(
      null,
      "This donation is being refunded, so it has no tax receipt to send."
    );
  }

  // staff decide whether a bank gift gets a tax receipt (a DAF's must not), and
  // a first one having gone out is the record that they said yes
  const is_bank_gift = bank_transfer_name(don.via) !== undefined;
  if (is_bank_gift && !(await receipt_was_sent(don.id))) {
    return dataWithError(
      null,
      "We haven't sent a tax receipt for this donation. Please contact support."
    );
  }

  const addr = [
    fv.data.address.street,
    fv.data.address.complement,
    fv.data.city,
    fv.data.state,
    fv.data.us_state,
    fv.data.country,
    fv.data.postal_code,
  ]
    .filter(Boolean)
    .join(", ");

  const donor: IDonor = {
    full_name: `${fv.data.name.first} ${fv.data.name.last}`,
    first_name: fv.data.name.first,
    address: addr,
  };

  // the recorded donor can be an organization, and the form holds only the name
  // of the person signed in: a copy has to name who the original named
  if (is_bank_gift && don.from_name) {
    donor.full_name = don.from_name;
    donor.first_name = don.from_name;
  }

  const receipts = await build_receipts(don, donor).catch((e) => {
    if (!(e instanceof NpoNotFoundError)) throw e;
    report_error(e, { donation_id: don.id, during: "receipt resend" });
    return null;
  });
  if (!receipts) {
    return dataWithError(
      null,
      "We couldn't build your receipt. Please contact support."
    );
  }
  for (const r of receipts) {
    const { node, subject } = dr.template(r);
    // `send_email` reports a refusal, but a render error throws before it
    const sent = await send_email_or_throw({
      node,
      subject,
      to: [don.from_email],
    }).catch((e) => {
      report_error(e, { donation_id: don.id, during: "receipt resend" });
      return null;
    });
    if (!sent) {
      return dataWithError(
        null,
        receipts.length > 1
          ? "We couldn't send all your receipts. Please try again."
          : "We couldn't send your receipt. Please try again."
      );
    }
  }

  return redirectWithSuccess(
    "..",
    receipts.length > 1 ? "Receipts sent" : "Receipt sent"
  );
};

/** any part of the charge behind this intent given back */
async function charge_refunded(intent_id: string): Promise<boolean> {
  const { latest_charge: lc } = await stripe.paymentIntents.retrieve(
    intent_id,
    { expand: ["latest_charge"] }
  );
  if (typeof lc === "string") throw new Error(`charge not expanded: ${lc}`);
  return (lc?.amount_refunded ?? 0) > 0;
}
