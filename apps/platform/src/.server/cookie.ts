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

/** Map of donation intent ID to expiry timestamp (milliseconds since epoch) */
export interface IDonationIntentExpiries extends Record<string, number> {}

/** Short-lived handoff so an internal campaign page shows its thank-you or
 * failure banner from a clean URL with no donor details in the address. */
export const campaign_thanks_cookie = createCookie("bg-campaign-thanks", {
  path: "/org",
  httpOnly: true,
  sameSite: "lax",
  secure: true,
  maxAge: 15 * 60,
  secrets: [session_secret],
});

export interface ICampaignThanksCookie {
  campaign_id: string;
  donation_id?: string;
  failed?: boolean;
}
