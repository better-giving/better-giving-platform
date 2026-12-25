/**
 * Actions Platform serves. `GET /connector/v1/hello` reports these beside
 * `HOSTED_SITE_ACTIONS`; the connector filters its tools from that list.
 */
export const CONNECTOR_ACTIONS = [
  "hello",
  "exchange",
  "disconnect",
  "list_nonprofits",
  "list_campaigns",
  "get_campaign",
  "create_campaign",
  "update_campaign_settings",
  "update_campaign_blocks",
  "publish_campaign",
  "end_campaign",
  "get_donation_page",
  "get_block_catalog",
  "list_forms",
  "get_form",
  "create_form",
  "update_form",
  "get_results",
  "list_donations",
  "list_donors",
  "get_donor",
  "list_recurring_gifts",
  "create_photo_upload_link",
] as const;

/**
 * Actions only a hosted nonprofit's site serves, in the connector's tool names.
 * `hello` has no key, so it cannot answer per nonprofit: it lists these beside
 * Platform's, and each side answers an action it lacks with a plain problem:
 * a site's own `replaced` names the tool to use, and Platform's `invalid`
 * (`unserved.ts`) points a classic nonprofit at the block actions. A classic
 * nonprofit's `record_donation` is a plain `unknown_action`.
 */
export const HOSTED_SITE_ACTIONS = [
  "update_campaign_content",
  "update_donation_page_content",
  "reset_donation_page",
  "get_content_catalog",
  "record_donation",
] as const;

/** the paths of those actions Platform has no route for, where a classic
 * nonprofit is pointed at the block actions. `record_donation` is left out:
 * its path is a Platform route whose POST is `unknown_action`, which a
 * classic nonprofit gets. The connector reads the `/content/catalog` answers
 * to tell the two kinds apart: tell its owner before changing them */
export const HOSTED_SITE_PATHS: readonly RegExp[] = [
  /^\/connector\/v1\/campaigns\/[^/]+\/content\/?$/i,
  /^\/connector\/v1\/donation-page\/content\/?$/i,
  /^\/connector\/v1\/donation-page\/reset\/?$/i,
  /^\/connector\/v1\/content\/catalog\/?$/i,
];
