import { CONNECTOR_DOCS_URL } from "./connector";

export const MCP_PROTOCOL_VERSION = "2025-06-18";
export const MCP_SERVER_INFO = {
  name: "better-giving",
  version: "1.0.0",
} as const;

/** the production MCP endpoint the guide names */
export const MCP_URL = "https://better.giving/agents/mcp";

export const MCP_TITLE = "Better Giving donations";
export const MCP_DESCRIPTION =
  "Find a nonprofit on Better Giving, quote a one-time USD donation, and hand the donor a Stripe-hosted checkout link.";

/** the site logo, `public/logo.png` (2048x2048) */
export const mcp_icons = (origin: string) => [
  { src: `${origin}/logo.png`, mimeType: "image/png", sizes: ["2048x2048"] },
];

export const server_card_url = (origin: string) =>
  `${origin}/.well-known/mcp/server-card.json`;

export const GUIDE = `# Better Giving agent donations

Connect to the remote MCP server at \`${MCP_URL}\` for
one-time USD donations.

## Laira skill

1. Ask the donor for a nonprofit name or EIN and call \`find_nonprofit\`. \`items\` holds only listed nonprofits whose name matches: \`match\` is \`exact\` when one is the name asked for, \`close\` when the closest are similar names (confirm which one with the donor), and \`none\` when no listed name matches, so do not offer an unrelated nonprofit instead. Entries in \`not_on_better_giving\` are not on Better Giving and cannot take a donation. Tell the donor, share \`onboarding_url\` so the nonprofit can join, and never call \`quote_donation\` with them. If \`external_lookup\` is \`invalid_query\`, ask for a nonprofit name of at least two characters or a 9-digit EIN. If it is anything else besides \`ok\` or \`not_found\`, say the IRS lookup is temporarily unavailable rather than saying the nonprofit was not found.
2. Confirm the recipient, donation amount, whether to add a 10%, 15%, 20%, or no Better Giving tip, and whether to cover the card fee. Each listed nonprofit carries \`increments\`: preset amounts, smallest first, each with a \`label\` written by the nonprofit itself. When the list is not empty, offer those amounts with their labels as the choices, plus a custom amount. An increment whose \`label\` is empty is offered as the amount alone. Only when the list is empty, offer $10, $25, $50, $100, or a custom amount. Present each label as the nonprofit's own words, and never invent or embellish what an amount achieves.
3. Call \`quote_donation\` and show every amount returned, including \`breakdown\`: what is charged and what the nonprofit receives after fees. \`increment_label\` is the nonprofit's label when the amount is exactly one of its increments with a label, and null otherwise; when it is null, state the amount alone. If the recipient refuses tips, ask again without one. If the nonprofit requires a mailing address, this checkout cannot take the gift.
4. Collect the donor's first name, last name, and email, then call \`donate\` with the unchanged quote token.
5. Give the donor the Stripe-hosted checkout link. Better Giving never receives card numbers.
6. Poll \`donation_status\` with the donation id until it is settled or expired. A declined card leaves Checkout open. \`expired\` means it lapsed. Call \`donate\` again with the same quote token to open a new Checkout, until the quote itself expires (one hour); then request a new quote.

Send \`Authorization: Bearer\` with the agent token when you have one. The hourly cap is per token, and otherwise per trusted client address.

Requests are also limited per client address. A request past that limit gets HTTP 429, with the seconds to wait in \`Retry-After\` and in the error's \`data.retry_after_s\`.

## Errors

Every error carries a stable \`code\` and a human \`message\`.

- A tool that ran but could not do what was asked returns a result with \`isError: true\` and \`structuredContent: { code, message }\`. \`invalid_input\` means the arguments were rejected: fix them and call again. \`internal_error\` is a failure on Better Giving's side: retry later. Other codes, such as \`quote_expired\`, \`recipient_unavailable\` or \`rate_limited\` for the hourly cap, are explained in \`message\`.
- A request the server could not act on gets a JSON-RPC \`error\` with the code in \`error.data.code\`: \`parse_error\`, \`invalid_request\`, \`method_not_found\`, \`method_not_allowed\` (HTTP 405), \`tool_not_found\` and \`invalid_params\` (both -32602), \`rate_limited\` (HTTP 429) and \`internal_error\`.

Repeated \`donate\` calls with the same quote token and an open Checkout return that Checkout and do not create another charge. Quote tokens are signed: send them back unchanged.

## Managing a nonprofit's own account

This server is for donors. Someone who runs a nonprofit on Better Giving manages its account through a separate MCP server, the Better Giving Connector: ${CONNECTOR_DOCS_URL}.

## Other APIs

The public read API and the nonprofit connector API are described by an OpenAPI 3.1 document at https://better.giving/openapi.json.
`;

export const tools = [
  {
    name: "find_nonprofit",
    description:
      "Find a Better Giving nonprofit by name or US EIN. items lists only listed nonprofits whose name matches the query, best first; match is exact when one is the name asked for, close when only similar names match (confirm with the donor), and none when no listed nonprofit matches. Each listed item carries increments: the nonprofit's preset amounts in USD, smallest first, each with a label in the nonprofit's own words. Offer them as the amount options, plus a custom amount; an increment with an empty label is offered as the amount alone. Offer generic amounts plus a custom amount only when increments is empty, and never invent what an amount achieves. IRS-verified 501(c)(3)s that are not on Better Giving come back in not_on_better_giving and cannot take a donation: tell the donor and share onboarding_url, and never pass them to quote_donation. If external_lookup is invalid_query, ask for a name of at least two characters or a 9-digit EIN. If external_lookup is not ok, not_found, or invalid_query, the IRS lookup is temporarily unavailable.",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" }, ein: { type: "string" } },
      anyOf: [{ required: ["query"] }, { required: ["ein"] }],
      additionalProperties: false,
    },
  },
  {
    name: "quote_donation",
    description:
      "Quote a one-time USD donation, including tip and optional card-fee coverage. increment_label is the nonprofit's own label when amount exactly equals one of its increments and that label is not empty, otherwise null; repeat it as the nonprofit's words, never as a claim of your own. breakdown shows where the money goes: amount + tip + fee_allowance = total_charged, and nonprofit_receives + platform_fee (1.5% of the donation amount, or of each member's share for a fund, for each nonprofit that turned off tips, whether or not the card fee is covered) + fiscal_sponsor_fee (2.9% of the donation amount, or of each member's share for a fund, for a fiscally sponsored nonprofit, whether or not the card fee is covered) + processing_fee (Stripe's card fee, estimated at its card rate) + better_giving_receives (the tip and what the fee allowance leaves after the card fee) = total_charged.",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        recipient_id: {
          oneOf: [
            { type: "integer", minimum: 1 },
            { type: "string", format: "uuid" },
          ],
        },
        amount: { type: "number", minimum: 2 },
        currency: { const: "USD" },
        frequency: { const: "one-time" },
        tip_percent: { enum: ["none", "10", "15", "20"] },
        cover_processing_fee: { type: "boolean" },
        program_id: { type: "string", format: "uuid" },
      },
      required: ["recipient_id", "amount"],
      additionalProperties: false,
    },
  },
  {
    name: "donate",
    description:
      "Create or recover a Stripe-hosted Checkout Session for an unchanged quote.",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      properties: {
        quote_token: { type: "string" },
        donor: {
          type: "object",
          properties: {
            email: { type: "string", format: "email" },
            first_name: { type: "string" },
            last_name: { type: "string" },
          },
          required: ["email", "first_name", "last_name"],
          additionalProperties: false,
        },
      },
      required: ["quote_token", "donor"],
      additionalProperties: false,
    },
  },
  {
    name: "donation_status",
    description:
      "Read the status and amounts of an agent donation without donor details.",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: { donation_id: { type: "string", format: "uuid" } },
      required: ["donation_id"],
      additionalProperties: false,
    },
  },
] as const;
