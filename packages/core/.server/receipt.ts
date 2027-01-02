import type { donation_receipt, IDonor } from "emails";
import { type IDonation, tax_receipt_id, tip_receipt_id } from "@/donations";
import { no_tax_receipt_reason } from "@/donations/helpers";
import { to_amount, to_receipt, to_tip_receipt } from "@/helpers/email";
import { app, base_url } from "./env";
import { npo_get } from "./pg/queries/npo";
import {
  type IPartnerGift,
  partner_gift_get,
  partner_display,
} from "./pg/queries/partner-payment";

function receipt_display(d: IDonation, partner: IPartnerGift | null) {
  return partner && d.currency !== "USD"
    ? partner_display(partner, d.upusd)
    : undefined;
}

/** A follow-up notice quotes the beneficiary line, excluding fees and tips. */
export async function receipt_gift_amount(
  d: IDonation,
  partner?: IPartnerGift | null
) {
  if (partner === undefined && d.currency !== "USD") {
    partner = await partner_gift_get(d.id);
  }
  const display = receipt_display(d, partner ?? null);
  return to_amount(
    display?.coin?.base ?? d.amount.base,
    display?.usd.base ?? d.amount.base / d.upusd,
    d.currency
  );
}

export class NpoNotFoundError extends Error {
  constructor(npo_id: string) {
    super(`NPO not found: ${npo_id}`);
    this.name = "NpoNotFoundError";
  }
}

/**
 * the receipts a gift is mailed under, by the queue send and the dashboard
 * resend alike: the gift's, then its tip's when it has one. a fund gift names
 * the fund, never its members: nothing records the set a split meant to pay, so
 * no read of its dists can tell one still landing from one skipped, and the
 * donor gave to the fund.
 */
export async function build_receipts(
  d: IDonation,
  from: IDonor
): Promise<donation_receipt.IData[]> {
  // daf grants (chariot or staff-recorded) are receipted by the daf, and
  // employer matches come from the employer, not the donor
  const is_ours = !d.via.startsWith("chariot") && !no_tax_receipt_reason(d.via);
  const partner = await partner_gift_get(d.id);
  const display = receipt_display(d, partner);
  const gift = display?.coin ? { ...d, amount: display.coin } : d;
  const ctx = {
    from,
    bg_npo_id: +app.npo_id,
    base_url,
    usd_parts: display?.usd,
  };
  const gift_ctx = {
    ...ctx,
    // derived from the donation, so a resend carries the number the donor
    // already has
    tax_receipt_id: is_ours ? await tax_receipt_id(d.id) : undefined,
    gift_url: partner?.gift_url ?? undefined,
  };

  const receipts: donation_receipt.IData[] = [];
  if (d.to_type === "npo") {
    const npo = await npo_get(+d.to_id);
    if (!npo) throw new NpoNotFoundError(d.to_id);
    receipts.push(to_receipt(gift, [npo.id], [npo], gift_ctx));
  } else {
    receipts.push(
      to_receipt(gift, [0], [{ id: 0, name: d.to_name }], gift_ctx)
    );
  }

  if (gift.amount.tip > 0 || (display?.usd.tip ?? 0) > 0) {
    receipts.push(
      to_tip_receipt(gift, {
        ...ctx,
        tax_receipt_id: is_ours ? await tip_receipt_id(d.id) : undefined,
      })
    );
  }
  return receipts;
}
