/**
 * Actions `GET /connector/v1/hello` reports as served. The connector filters
 * its tools from this list.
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
 * Platform's, and each side answers an action it lacks with a plain problem
 * (a site's own `replaced`, Platform's `invalid` below) that names the tool to
 * use instead.
 */
export const HOSTED_SITE_ACTIONS = [
  "update_campaign_content",
  "update_donation_page_content",
  "reset_donation_page",
  "get_content_catalog",
  "record_donation",
] as const;

/** the paths those actions run at, on a site */
export const HOSTED_SITE_PATHS: readonly RegExp[] = [
  /^\/connector\/v1\/campaigns\/[^/]+\/content$/,
  /^\/connector\/v1\/donation-page\/content$/,
  /^\/connector\/v1\/donation-page\/reset$/,
  /^\/connector\/v1\/content\/catalog$/,
  /^\/connector\/v1\/donations$/,
];
