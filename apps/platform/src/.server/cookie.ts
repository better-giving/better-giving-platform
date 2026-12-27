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
