import { href, matchPath } from "react-router";

/** Checkout strips these fields from saved internal links. The campaign's
 * 303 also removes the return marker and any fields Stripe adds. */
export const RETURN_PARAMS = [
  "thanks",
  "notice",
  "donation_id",
  "donation_amount",
  "donation_currency",
  "donor_name",
  "payment_method",
  "redirect_status",
  "payment_intent",
  "payment_intent_client_secret",
  "setup_intent",
  "setup_intent_client_secret",
  "source_type",
] as const;

export interface ICampaignReturn {
  /** selects this checkout's signed cookie on the campaign page */
  campaign_return?: string;
}

export interface IDonationDest {
  /** where the donor lands once the donation is through */
  url: string;
  /** a `success_redirect` destination rather than our own frameable
   * `/donations/:id` receipt. non-receipt pages may send `X-Frame-Options` or
   * `frame-ancestors`, so embedded forms ask the host page to navigate the top
   * window and open fallback links in a new tab. */
  is_custom: boolean;
}

export interface IDonationReturnUrl extends ICampaignReturn {
  /** id of the donation row our own receipt route reads */
  donation_id: string;
  base_url: string;
  success_redirect?: string | null;
  /** what the donor paid, in `currency`, as the rail counts it */
  amount: number | string;
  currency: string;
  /** the rail it came in on — "card", "daf", "crypto", a wallet's
   * `expressPaymentType`, paypal's payment-source key */
  payment_method: string;
  /** name parts in display order; whatever the rail happens to know */
  donor_name?: (string | undefined)[];
}

/** resolves the post-donation destination across every payment rail. */
export function donation_return_url(x: IDonationReturnUrl): IDonationDest {
  const custom = x.success_redirect;
  if (!custom) {
    return {
      url: new URL(
        `${x.base_url}${href("/donations/:id", { id: x.donation_id })}`
      ).toString(),
      is_custom: false,
    };
  }

  const url = new URL(custom);
  const base = new URL(x.base_url);
  if (
    url.protocol === base.protocol &&
    url.host.replace(/^www\./, "") === base.host.replace(/^www\./, "")
  ) {
    // the signed cookies belong to the host that created the intent.
    url.host = base.host;
    for (const key of RETURN_PARAMS) url.searchParams.delete(key);
    if (matchPath("/org/:org/:campaign", url.pathname) !== null) {
      url.searchParams.set("thanks", x.campaign_return ?? "1");
    }
    return { url: url.toString(), is_custom: true };
  }

  // params are the merchant's contract for their own external thank-you page.
  url.searchParams.set("donation_amount", x.amount.toString());
  url.searchParams.set("donation_currency", x.currency);
  url.searchParams.set("donation_id", x.donation_id);
  url.searchParams.set("payment_method", x.payment_method);
  // omitted rather than sent empty or invented: this lands in someone's
  // "Thank you, ___" verbatim.
  const name = (x.donor_name ?? [])
    .map((p) => p?.trim())
    .filter(Boolean)
    .join(" ");
  if (name) url.searchParams.set("donor_name", name);

  return { url: url.toString(), is_custom: true };
}
