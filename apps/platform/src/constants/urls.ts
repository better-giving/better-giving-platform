import { socials as brand_socials, INTERCOM_HELP } from "@better-giving/brand";
import { base_url } from "./env";

// re-exported so app code keeps one import path for urls; the value itself lives
// in the brand package because the email templates deep-link into the same centre.
export { INTERCOM_HELP };

export const PRIVACY_POLICY = `${base_url}/privacy-policy/`;
export const TERMS_OF_USE_NPO = `${base_url}/terms-of-use-npo/`;
export const TERMS_OF_USE_DONOR = `${base_url}/terms-of-use/`;
export const guidestar = {
  seal: "https://widgets.guidestar.org/prod/v1/pdp/transparency-seal/14574957/svg",
  profile:
    "https://app.candid.org/profile/14574957/better-giving-inc-87-3758939",
};

export const DEV_DOCS_BASE_URL = "https://developer.better.giving";
export const BOOK_A_DEMO =
  "https://meetings-eu1.hubspot.com/chauncey-st-john/better-giving-nonprofit-demo";
export const GITHUB_REPO =
  "https://github.com/better-giving/better-giving-platform";

export const socials = {
  ...brand_socials,
  intercom: INTERCOM_HELP,
};

export const referrals_hub = `${INTERCOM_HELP}/collections/13341032-referral-program-resource-hub`;

/** the app's own vercel blob store */
export const BLOB_STORE_HOST =
  "cnfc6hjkztdschkg.public.blob.vercel-storage.com";

/** the CDN that serves the public static assets (images, videos, downloads) */
export const STATIC_ORIGIN = "https://cdn.better.giving";

/**
 * object keys are stored with literal escape sequences in some names
 * (`F%20-%20…`), so each path segment is encoded: a `%` sent as-is would be
 * read by the browser as an escape and the object would 404. separators and
 * ordinary keys come through untouched.
 */
const encode_key = (path: string) =>
  path.split("/").map(encodeURIComponent).join("/");

export const static_url = (path: string) =>
  `${STATIC_ORIGIN}/migrated/static/${encode_key(path)}`;
