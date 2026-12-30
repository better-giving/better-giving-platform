import { createCookie } from "react-router";
import { session_secret } from "$/env-site";
export const reg_cookie = createCookie("bg-registration", { path: "/" });
export const bg_session = createCookie("bg-session", {
  secrets: [session_secret],
});

// give temporary donation access
export const donations_cookie = createCookie("donations", {
  path: "/",
  secrets: [session_secret],
  secure: true,
  sameSite: "none",
});

/** the label of the hosted site this browser last came back to from Intuit,
 * whether or not QuickBooks was connected.
 * unsigned: a label is public, and it is looked up before it is used */
export const qb_site_cookie = createCookie("bg-qb-site", {
  path: "/accounting",
  httpOnly: true,
  secure: true,
  sameSite: "lax",
  maxAge: 60 * 60 * 24 * 365,
});

/** Map of donation intent ID to expiry timestamp (milliseconds since epoch) */
export interface IDonationIntentExpiries extends Record<string, number> {}

/** A checkout can outlast the guest grant. Its marker selects a gift but
 * grants no access, even when the donor returns signed in. */
export function campaign_return_cookie(marker: string) {
  return createCookie(`bg-campaign-return-${marker}`, {
    path: "/org",
    httpOnly: true,
    sameSite: "lax",
    secure: true,
    maxAge: 60 * 60,
    secrets: [session_secret],
  });
}

export interface ICampaignReturnCookie {
  marker: string;
  campaign_id: string;
  donation_id: string;
  crypto_pledge?: number;
}

/** Short-lived handoff so an internal campaign page shows its thank-you or
 * failure banner from a clean URL with no donor details in the address. */
export function campaign_thanks_cookie(notice: string) {
  return createCookie(`bg-campaign-thanks-${notice}`, {
    path: "/org",
    httpOnly: true,
    sameSite: "lax",
    secure: true,
    maxAge: 15 * 60,
    secrets: [session_secret],
  });
}

export interface ICampaignThanksCookie {
  notice: string;
  campaign_id: string;
  donation_id?: string;
  crypto_pledge?: number;
  failed?: boolean;
}
