import { href, matchPath } from "react-router";

export interface IDonationDest {
  /** where the donor lands once the donation is through */
  url: string;
  /** a `success_redirect` destination rather than our own frameable
   * `/donations/:id` receipt. non-receipt pages may send `X-Frame-Options` or
   * `frame-ancestors`, so embedded forms ask the host page to navigate the top
   * window and open fallback links in a new tab. */
  is_custom: boolean;
}

export interface IDonationReturnUrl {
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
  if (url.origin === new URL(x.base_url).origin) {
    // internal campaign pages resolve the gift server-side from the signed
    // donations cookie, keeping donor details and gift ids out of our urls.
    if (matchPath("/org/:org/:campaign", url.pathname) !== null) {
      url.searchParams.set("thanks", "1");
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
