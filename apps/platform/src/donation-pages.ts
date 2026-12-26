import { matchPath } from "react-router";

/** every page where a donor starts a gift, and the thank-you page, where a
 * donor adds messages, a dedication and an employer. the form editor's preview
 * also takes real gifts, but it is its owner's page, so it is not here.
 * no ad, analytics or session-recording tool runs on these */
const donation_pages = [
  "/donate/:id",
  "/campaigns/:fund_id/donate",
  "/org/:org/:campaign",
  "/about-us",
  "/forms/:id",
  "/donate-widget/:id",
  "/donations/:id",
];

/** ignores letter case and a trailing slash, as the router does */
export const is_donation_page = (pathname: string) =>
  donation_pages.some((pattern) => matchPath(pattern, pathname) !== null);
