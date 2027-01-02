import type { JsonSchema } from "@valibot/to-json-schema";
import type { ObjectEntries, ObjectSchema } from "valibot";
import type { IBalanceTx } from "@/balance-txs";
import type { IBapp } from "@/banking";
import { CONNECTOR_APP_IDS } from "@/connector-apps";
import { API_ERROR_STATUS } from "@/helpers/api-error";
import type { TickerCategory } from "@/nav/interfaces";
import {
  ein_ref,
  MAX_RECEIPT_MSG_CHAR,
  npo_ref,
  npos_search,
} from "@/npo/schema";
import type { HeldRail, PayoutStatus } from "@/payouts";
import type { TPayoutTo } from "@/payouts/payout-to";
import type { grant_state } from "@/payouts/wise-path";
import type { TConnectIneligibility } from "@/stripe-connect/eligibility";
import type { TConnectStatus } from "@/stripe-connect/readiness";
import type { TSentStanding, TUnsentKind } from "@/stripe-connect/sent";
import type { V2RecipientAccount } from "@/wise";
import { CONNECTOR_ACTIONS, HOSTED_SITE_ACTIONS } from "../connector/actions";
import {
  BODY_KEYS,
  type BodyKey,
  EXPECTED_VERSION,
  exchange_body,
  QUERY_PARAMS,
  type QueryParam,
} from "../connector/inputs";
import { PROBLEM_CODES } from "../connector/problem";
import type {
  balance_tx_row,
  earning_row,
  hold_row,
  referral_payout_row,
} from "../partner/dashboard/rows";
import { EVENT_TYPES, type EventType } from "../partner/event-types";
import type { HistoryType } from "../partner/history";
import { MAX_MEMBERS } from "../partner/members";
import {
  INTERVALS,
  payment_request,
  recurring_request,
} from "../partner/payment-schema";
import { PROBLEM_CODES as PARTNER_PROBLEM_CODES } from "../partner/problem";
import { RAIL_STATES, RAILS } from "../partner/readiness";
import {
  MAX_WALLET_HOSTS_LISTED,
  MAX_WALLET_HOSTS_PER_NPO,
} from "../partner/wallet-hosts";
import type { HeldRails } from "../payouts/payouts-page";
import type { OwedState } from "../pg/queries/owed-history";
import { wire_schema } from "./wire-schema";

type Method = "get" | "post" | "patch" | "put" | "delete";
type Json = Record<string, unknown>;

/** one documented operation, and the route module that serves it: a file under
 * apps/platform/src/routes, or `partner-api/routes/<file>` for one under
 * apps/partner-api/src/routes, no extension */
export interface IOperation {
  route: string;
  path: string;
  method: Method;
  op: Json & { operationId: string };
}

/** route modules under `api.*` and `connector.v1.*` left out of the document */
export const EXCLUDED: Record<string, string> = {
  "api.$": "catch-all",
  "api.alchemy-webhook.$chain_id": "webhook",
  "api.alchemy-webhook.$chain_id_.$signing_key": "webhook",
  "api.anvil-doc.$eid": "internal",
  "api.anvil-webhook": "webhook",
  "api.auth.$": "auth",
  "api.chariot-webhook": "webhook",
  "api.crypto-intents.$id": "checkout",
  "api.donation-intents": "checkout",
  "api.docs": "internal",
  "api.donation-notifications": "internal",
  "api.file-upload": "internal",
  "api.me": "session",
  "api.nav-txs": "admin",
  "api.nowpayments-webhook": "webhook",
  "api.npo.$id.donors": "dashboard",
  "api.npo.$id.payouts": "dashboard",
  "api.npo.$id.programs": "dashboard",
  "api.npo.$id.sf-metrics": "dashboard",
  "api.npos.dividend-log-simul": "admin",
  "api.npos.interest-log-simul": "admin",
  "api.paypal-webhook": "webhook",
  "api.resources.download.$file": "internal",
  "api.session": "session",
  "api.stripe-connect.callback": "auth",
  "api.stripe-connect.start": "auth",
  "api.stripe-webhook": "webhook",
  "api.wise.$": "internal",
  "api.zapier.generate.$id": "zapier",
  "api.zapier.me": "zapier",
  "api.zapier.triggers.new-donation": "zapier",
  "connector.v1.$": "catch-all",
  "connector.v1._index": "catch-all",
};

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

const STATUS_TEXT: Record<number, string> = {
  400: "The request is malformed.",
  401: "The API key is missing or no longer valid.",
  404: "Nothing matches this request.",
  409: "The request conflicts with the resource's current state.",
  422: "The request failed validation; `errors` names each field.",
  429: "Too many requests. Wait, then retry.",
  500: "Better Giving hit an error.",
  502: "The nonprofit's own site did not answer, or refused its connection.",
  503: "The nonprofit's own site is not available yet.",
};

/** an error response carrying `schema` as `media`, inline so a reader of one
 * operation sees its error schema without resolving a shared response */
const error_response = (status: number, media: string, schema: string) => ({
  description: STATUS_TEXT[status],
  content: { [media]: { schema: ref(schema) } },
});

const api_errors = (...statuses: number[]) =>
  Object.fromEntries(
    statuses.map((s) => [s, error_response(s, "application/json", "ApiError")])
  );

const problems = (...statuses: number[]) =>
  Object.fromEntries(
    statuses.map((s) => [
      s,
      error_response(s, "application/problem+json", "ConnectorProblem"),
    ])
  );

/** a keyed action's error responses: the key check (401, 429), input
 * validation (422), connector_route's 500 and a hosted nonprofit's site being
 * unreachable (502) or not ready (503), plus the action's own
 * `refuses` */
const keyed_problems = (refuses: number[]) =>
  problems(
    ...[...new Set([401, 422, 429, 500, 502, 503, ...refuses])].sort(
      (a, b) => a - b
    )
  );

const ok = (description: string, schema: Json = { type: "object" }) => ({
  description,
  content: { "application/json": { schema } },
});

const path_param = (name: string, schema: JsonSchema, description: string) => ({
  name,
  in: "path",
  required: true,
  description,
  schema,
});

const NPOS_SEARCH_DOCS: Record<keyof typeof npos_search.entries, string> = {
  query: "Free-text search over nonprofit names and descriptions.",
  page: "1-based page number.",
  endow_designation: "Comma-separated organization designations.",
  sdgs: "Comma-separated UN Sustainable Development Goal numbers (1-17).",
  kyc_only: "Comma-separated `true`/`false`: donor KYC required.",
  fund_opt_in: "Comma-separated `true`/`false`: opted into fundraisers.",
  published:
    "Comma-separated `true`/`false`: public Better Giving page is published.",
  countries: "Comma-separated headquarters countries.",
  fields: "Comma-separated fields each item carries.",
};

/** one query parameter per entry of a valibot object, typed from its input side */
function query_params<E extends ObjectEntries>(
  schema: ObjectSchema<E, undefined>,
  docs: Record<keyof E, string>
) {
  const { properties = {}, required = [] } = wire_schema(schema) as {
    properties?: Record<string, JsonSchema>;
    required?: string[];
  };
  return Object.entries(properties).map(([name, s]) => ({
    name,
    in: "query",
    required: required.includes(name),
    description: docs[name as keyof E],
    schema: s,
  }));
}

const search_q = {
  name: "q",
  in: "query",
  required: false,
  description: "Fuzzy search. Without it, the first 10 are returned.",
  schema: { type: "string" },
};

const NETWORK_NAME = {
  type: "string",
  description: "`network` as a donor reads it: TRON for `trx`.",
};

const ESTIMATE = {
  type: "object",
  required: ["min", "usdpu"],
  properties: {
    min: { type: "number", description: "Minimum gift, in shares or tokens." },
    usdpu: { type: "number", description: "USD per unit." },
  },
};

const public_ops = (): IOperation[] => [
  {
    route: "api.npos._index",
    path: "/api/npos",
    method: "get",
    op: {
      operationId: "search_nonprofits",
      summary: "Search nonprofits",
      parameters: query_params(npos_search, NPOS_SEARCH_DOCS),
      responses: {
        200: ok("A page of nonprofits."),
        ...api_errors(400, 500),
      },
    },
  },
  {
    route: "api.npos.$id",
    path: "/api/npos/{id}",
    method: "get",
    op: {
      operationId: "get_nonprofit",
      summary: "Get a nonprofit by id or slug",
      parameters: [
        path_param(
          "id",
          wire_schema(npo_ref),
          "The nonprofit's numeric id, or its slug."
        ),
      ],
      responses: {
        200: ok("The nonprofit's public profile."),
        ...api_errors(400, 404, 500),
      },
    },
  },
  {
    route: "api.npos.ein.$id",
    path: "/api/npos/ein/{id}",
    method: "get",
    op: {
      operationId: "get_nonprofit_by_ein",
      summary: "Get a nonprofit by registration number (EIN)",
      parameters: [
        path_param(
          "id",
          wire_schema(ein_ref),
          "Registration number, letters and digits only, or a US EIN as NN-NNNNNNN."
        ),
      ],
      responses: {
        200: ok("The nonprofit with this registration number."),
        ...api_errors(400, 404, 500),
      },
    },
  },
  {
    route: "api.currencies",
    path: "/api/currencies",
    method: "get",
    op: {
      operationId: "list_currencies",
      summary: "List donation currencies with USD rates",
      responses: {
        200: ok("Supported currencies, with the caller's preferred one."),
        ...api_errors(500),
      },
    },
  },
  {
    route: "api.tickers._index",
    path: "/api/tickers",
    method: "get",
    op: {
      operationId: "search_tickers",
      summary: "Search stock tickers accepted as gifts",
      parameters: [search_q],
      responses: {
        200: ok("Up to 10 tickers.", {
          type: "array",
          items: { type: "object" },
        }),
        ...api_errors(500),
      },
    },
  },
  {
    route: "api.tickers.$symbol.estimate",
    path: "/api/tickers/{symbol}/estimate",
    method: "get",
    op: {
      operationId: "estimate_ticker",
      summary: "Get the price and minimum gift for a stock ticker",
      parameters: [path_param("symbol", { type: "string" }, "Ticker symbol.")],
      responses: {
        200: ok("The minimum gift in shares and the USD price.", ESTIMATE),
        ...api_errors(404, 500),
      },
    },
  },
  {
    route: "api.tokens._index",
    path: "/api/tokens",
    method: "get",
    op: {
      operationId: "search_tokens",
      summary: "Search crypto tokens accepted as gifts",
      description:
        "Leaves out a token while the crypto processor has it switched off. One just switched off can stay listed for some minutes: `estimate_token` then answers 422 `coin_not_accepted`.",
      parameters: [search_q],
      responses: {
        200: ok("Up to 10 tokens.", {
          type: "array",
          items: { type: "object" },
        }),
        ...api_errors(500),
      },
    },
  },
  {
    route: "api.tokens.$code.estimate",
    path: "/api/tokens/{code}/estimate",
    method: "get",
    op: {
      operationId: "estimate_token",
      summary: "Get the price and minimum gift for a crypto token",
      parameters: [path_param("code", { type: "string" }, "Token code.")],
      responses: {
        200: ok("The minimum gift in tokens and the USD price.", ESTIMATE),
        ...api_errors(404, 500),
        422: {
          ...error_response(422, "application/json", "ApiError"),
          description:
            "The crypto processor doesn't take this token now (`coin_not_accepted`). Choose another.",
        },
      },
    },
  },
  {
    route: "api.top-countries",
    path: "/api/top-countries",
    method: "get",
    op: {
      operationId: "list_top_countries",
      summary: "List the countries giving the most this week",
      responses: {
        200: ok("Up to 10 country names.", {
          type: "array",
          items: { type: "string" },
        }),
        ...api_errors(500),
      },
    },
  },
];

const PARAM_SCHEMA: Record<QueryParam, Json> = {
  status: {
    type: "string",
    enum: ["draft", "published", "ended"],
    description: "Only campaigns in this state.",
  },
  cursor: {
    type: "string",
    description: "The `next_cursor` of the previous page.",
  },
  limit: {
    type: "integer",
    minimum: 1,
    maximum: 100,
    default: 25,
    description: "Page size.",
  },
  campaign_id: { type: "string", description: "Only this campaign's gifts." },
  from: { type: "string", format: "date", description: "First day, UTC." },
  to: { type: "string", format: "date", description: "Last day, UTC." },
  q: { type: "string", maxLength: 200, description: "Name or email search." },
};

const FIELD_SCHEMA: Record<BodyKey, Json> = {
  title: { type: "string", minLength: 1, maxLength: 200 },
  goal: {
    description: '`{amount, currency: "USD"}`, or null for no goal.',
    type: ["object", "null"],
  },
  end_date: {
    description: "Last day, YYYY-MM-DD, or null for no end.",
    type: ["string", "null"],
  },
  time_zone: {
    description: "Send it back as read; this action can't change it.",
  },
  sharing: {
    description: "Send it back as read; this action can't change it.",
  },
  expected_version: {
    type: "string",
    pattern: EXPECTED_VERSION.source,
    description:
      "The `version` you read. If the campaign changed since, the write is a 409 `stale_read`.",
  },
  blocks: { type: "array", items: { type: "object" } },
  gifts_go_to: {
    description:
      "Campaigns: a program id, or null for the general fund. Forms: as `get_form` shows it.",
  },
  name: { type: "string" },
  status: { type: "string", enum: ["active", "inactive"] },
  suggested_amounts: { type: "array" },
  frequencies: { type: "array", items: { type: "string" } },
  donate_methods: { type: "array", items: { type: "string" } },
  id: { description: "Send it back as read; this action can't change it." },
  campaign_id: {
    description: "Send it back as read; this action can't change it.",
  },
  updated_at: {
    type: "string",
    description:
      "The `updated_at` you read. If the form changed since, the write is a 409 `stale_read`.",
  },
  minimum: {
    description: "Send it back as read; this action can't change it.",
  },
  maximum: {
    description: "Send it back as read; this action can't change it.",
  },
  allowed_origins: {
    description: "Send it back as read; this action can't change it.",
  },
  confirm: {
    const: true,
    description: "Confirms a change donors will see.",
  },
  target: { type: "string", description: "The campaign id." },
  slot: { const: "hero" },
};

const KEYED = [{ connectorKey: [] }];

const id_param = (what: string) =>
  path_param("id", { type: "string" }, `The ${what} id.`);

function query_of(action: keyof typeof QUERY_PARAMS) {
  return QUERY_PARAMS[action].map((name: QueryParam) => ({
    name,
    in: "query",
    required: false,
    schema: PARAM_SCHEMA[name],
  }));
}

function body_of(
  action: keyof typeof BODY_KEYS,
  required: string[] = [],
  optional = false
) {
  const keys: readonly BodyKey[] = BODY_KEYS[action];
  return {
    required: !optional,
    content: {
      "application/json": {
        schema: {
          type: "object",
          additionalProperties: false,
          required,
          properties: Object.fromEntries(keys.map((k) => [k, FIELD_SCHEMA[k]])),
        },
      },
    },
  };
}

const idempotency_key = (required: boolean) => ({
  name: "Idempotency-Key",
  in: "header",
  required,
  description: required
    ? "One logical write per key for 24 hours; a retry with the same key and body replays the first answer."
    : "Optional. When sent, a retry with the same key and body replays the first answer, as on `create_campaign`.",
  schema: { type: "string", minLength: 1, maxLength: 255 },
});

const partner_idempotency_key = {
  name: "Idempotency-Key",
  in: "header",
  required: false,
  description:
    "Optional, and kept for good, one gift per key per nonprofit. The same key and body replays the first answer, except on `POST /payments` when the donor can no longer pay the PayPal or Venmo payment it made: that answers a new payment, as `POST /payments` describes; the same key with another `gift_id`, or with a difference that is a conflict under one `gift_id`, is a 409 `idempotency_conflict`. Without it, `gift_id` alone answers repeats.",
  schema: { type: "string", minLength: 1, maxLength: 255 },
};

const keyed_read = (
  route: string,
  path: string,
  action: keyof typeof QUERY_PARAMS,
  summary: string,
  extra: { id_of?: string; refuses?: number[] } = {}
): IOperation => ({
  route,
  path,
  method: "get",
  op: {
    operationId: action,
    summary,
    security: KEYED,
    parameters: [
      ...(extra.id_of ? [id_param(extra.id_of)] : []),
      ...query_of(action),
    ],
    responses: {
      200: ok(summary),
      ...keyed_problems(extra.refuses ?? []),
    },
  },
});

const keyed_write = (
  route: string,
  path: string,
  method: Method,
  action: keyof typeof BODY_KEYS,
  summary: string,
  extra: {
    id_of?: string;
    /** the Idempotency-Key header: required, optional, or not read */
    idem?: boolean;
    required?: string[];
    created?: Json;
    /** no body at all reads as `{}` */
    body_optional?: boolean;
    /** 4xx beyond the key check, validation and the Idempotency-Key 400 */
    refuses?: number[];
  }
): IOperation => ({
  route,
  path,
  method,
  op: {
    operationId: action,
    summary,
    security: KEYED,
    parameters: [
      ...(extra.id_of ? [id_param(extra.id_of)] : []),
      ...(extra.idem === undefined ? [] : [idempotency_key(extra.idem)]),
    ],
    requestBody: body_of(action, extra.required, extra.body_optional),
    responses: {
      ...(extra.created
        ? {
            ...(extra.idem === undefined
              ? {}
              : {
                  200: ok(
                    "A retry with the same Idempotency-Key, replaying the first answer."
                  ),
                }),
            201: ok("Created.", extra.created),
          }
        : { 200: ok("The resource after the change.") }),
      ...keyed_problems([
        ...(extra.idem === undefined ? [] : [400]),
        ...(extra.refuses ?? []),
      ]),
    },
  },
});

const connector_ops = (): IOperation[] => [
  {
    route: "connector.v1.hello",
    path: "/connector/v1/hello",
    method: "get",
    op: {
      operationId: "hello",
      summary: "Get the connector contract and the actions served",
      security: [],
      responses: {
        200: ok("The contract.", {
          type: "object",
          required: ["service", "contract", "release", "name", "actions"],
          properties: {
            service: { const: "better-giving" },
            contract: { const: 1 },
            release: { type: "string" },
            name: { type: "string" },
            actions: {
              type: "array",
              items: {
                type: "string",
                enum: [...CONNECTOR_ACTIONS, ...HOSTED_SITE_ACTIONS],
              },
            },
          },
        }),
        ...problems(429, 500),
      },
    },
  },
  {
    route: "connector.v1.exchange",
    path: "/connector/v1/exchange",
    method: "post",
    op: {
      operationId: "exchange",
      summary: "Exchange an authorization code for an API key",
      security: [],
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: wire_schema(exchange_body) },
        },
      },
      responses: {
        200: ok("The API key and the nonprofit's name.", {
          type: "object",
          required: ["key", "name"],
          properties: { key: { type: "string" }, name: { type: "string" } },
        }),
        ...problems(400, 429, 500),
      },
    },
  },
  {
    route: "connector.v1.disconnect",
    path: "/connector/v1/disconnect",
    method: "post",
    op: {
      operationId: "disconnect",
      summary: "Revoke the calling API key",
      security: KEYED,
      responses: {
        204: { description: "Revoked." },
        ...problems(401, 429, 500),
      },
    },
  },
  keyed_read(
    "connector.v1.campaigns",
    "/connector/v1/campaigns",
    "list_campaigns",
    "List campaigns"
  ),
  keyed_write(
    "connector.v1.campaigns",
    "/connector/v1/campaigns",
    "post",
    "create_campaign",
    "Create a draft campaign",
    {
      idem: true,
      required: ["title"],
      created: { type: "object" },
      refuses: [409],
    }
  ),
  keyed_read(
    "connector.v1.campaigns.$id",
    "/connector/v1/campaigns/{id}",
    "get_campaign",
    "Get a campaign",
    { id_of: "campaign", refuses: [404] }
  ),
  keyed_write(
    "connector.v1.campaigns.$id.settings",
    "/connector/v1/campaigns/{id}/settings",
    "patch",
    "update_campaign_settings",
    "Change a campaign's goal or end date",
    { id_of: "campaign", refuses: [404, 409] }
  ),
  keyed_write(
    "connector.v1.campaigns.$id.blocks",
    "/connector/v1/campaigns/{id}/blocks",
    "patch",
    "update_campaign_blocks",
    "Change a campaign page's blocks",
    { id_of: "campaign", required: ["blocks"], refuses: [404, 409] }
  ),
  keyed_write(
    "connector.v1.campaigns.$id.publish",
    "/connector/v1/campaigns/{id}/publish",
    "post",
    "publish_campaign",
    "Publish a campaign",
    { id_of: "campaign", body_optional: true, refuses: [404, 409] }
  ),
  keyed_write(
    "connector.v1.campaigns.$id.end",
    "/connector/v1/campaigns/{id}/end",
    "post",
    "end_campaign",
    "End a campaign",
    { id_of: "campaign", body_optional: true, refuses: [404] }
  ),
  keyed_read(
    "connector.v1.donation-page",
    "/connector/v1/donation-page",
    "get_donation_page",
    "Get the nonprofit's donation page",
    { refuses: [404] }
  ),
  keyed_read(
    "connector.v1.blocks.catalog",
    "/connector/v1/blocks/catalog",
    "get_block_catalog",
    "List the blocks a campaign page can hold"
  ),
  keyed_read(
    "connector.v1.forms",
    "/connector/v1/forms",
    "list_forms",
    "List donation forms"
  ),
  keyed_write(
    "connector.v1.forms",
    "/connector/v1/forms",
    "post",
    "create_form",
    "Create a donation form",
    { idem: false, created: { type: "object" }, refuses: [404, 409] }
  ),
  keyed_read(
    "connector.v1.forms.$id",
    "/connector/v1/forms/{id}",
    "get_form",
    "Get a donation form",
    { id_of: "form", refuses: [404] }
  ),
  keyed_write(
    "connector.v1.forms.$id",
    "/connector/v1/forms/{id}",
    "patch",
    "update_form",
    "Change a donation form",
    { id_of: "form", refuses: [404, 409] }
  ),
  keyed_read(
    "connector.v1.results",
    "/connector/v1/results",
    "get_results",
    "Get fundraising totals",
    { refuses: [404] }
  ),
  keyed_read(
    "connector.v1.donations",
    "/connector/v1/donations",
    "list_donations",
    "List donations",
    { refuses: [404] }
  ),
  keyed_read(
    "connector.v1.memberships",
    "/connector/v1/memberships",
    "list_nonprofits",
    "List the signed-in user's nonprofits"
  ),
  keyed_read(
    "connector.v1.donors",
    "/connector/v1/donors",
    "list_donors",
    "List donors"
  ),
  keyed_read(
    "connector.v1.donors.$id",
    "/connector/v1/donors/{id}",
    "get_donor",
    "Get a donor and their gifts",
    { id_of: "donor", refuses: [404] }
  ),
  keyed_read(
    "connector.v1.recurring",
    "/connector/v1/recurring",
    "list_recurring_gifts",
    "List recurring gifts"
  ),
  keyed_write(
    "connector.v1.photos.upload-link",
    "/connector/v1/photos/upload-link",
    "post",
    "create_photo_upload_link",
    "Create a one-time link for uploading a campaign photo",
    {
      required: ["target"],
      refuses: [404, 409],
      created: {
        type: "object",
        required: ["url", "expires_at"],
        properties: {
          url: { type: "string", format: "uri" },
          expires_at: { type: "string", format: "date-time" },
        },
      },
    }
  ),
];

/** a map keyed by method: every method this version names is present, and a
 * method added within v1 arrives as one more key of the same shape, which a
 * consumer that doesn't know it ignores */
const per_rail = (schema: Json) => ({
  type: "object",
  description:
    "Keyed by method. Every method listed here is present; ignore a key you don't recognize.",
  additionalProperties: schema,
  required: [...RAILS],
  properties: Object.fromEntries(RAILS.map((r) => [r, schema])),
});

const minor = (description: string) => ({
  type: "integer",
  minimum: 0,
  description,
});

const WALLET_STATE = {
  type: "object",
  required: ["state", "detail"],
  properties: {
    state: { type: "string", enum: ["active", "inactive"] },
    detail: {
      type: ["string", "null"],
      description:
        "Why the wallet is inactive: Stripe's own message, or `registering` or `domain disabled`. Null when Stripe gives none.",
    },
  },
};

/** one embedding host of the key's nonprofit, as readiness and
 * `/wallet-hosts` serve it */
const PARTNER_WALLET_HOST = {
  type: "object",
  description:
    "A hostname the site embeds its forms on, and whether Apple Pay, Google Pay and Link can show there. A wallet shows only on a `registered` host whose wallet is `active`. Cards and every other method work on any host, whatever its status.",
  required: ["host", "status", "wallets"],
  properties: {
    host: { type: "string", description: "Lower case, no scheme or port." },
    status: {
      type: "string",
      enum: ["registered"],
      description:
        "Always `registered`: every host in the list can take wallets for this nonprofit. A host you send is registered by the `PUT` that sends it, and the hosts Better Giving always keeps are registered too. Whether each wallet can show yet is in `wallets`. Before it answers, the `PUT` registers each host it adds with the wallets. A host not registered yet reads `inactive` with `registering`, a host whose wallet domain is switched off reads `inactive` with `domain disabled`, and any other wallet that isn't active reads `inactive` with the provider's reason, or `null` when it gives none.",
    },
    wallets: {
      type: "object",
      required: ["apple_pay", "google_pay", "link"],
      properties: {
        apple_pay: WALLET_STATE,
        google_pay: WALLET_STATE,
        link: WALLET_STATE,
      },
    },
  },
};

const USD_PER_UNIT = {
  type: "string",
  pattern: "^[0-9]+(?:[.][0-9]+)?$",
  description:
    "US dollars for one unit of the currency, as decimal text. `1` in USD.",
  examples: ["1.07040022264325"],
};

const CURRENCY_LIMITS = {
  type: "object",
  properties: {
    min_gift_minor: minor("The smallest `gift` part."),
    max_total_minor: minor("The largest total of the four parts."),
    max_recurring_total_minor: minor(
      "The largest total of the four parts on a recurring gift."
    ),
  },
};

const PARTNER_READINESS = {
  type: "object",
  description:
    "What the key's nonprofit can take right now. Money is integer minor units, in USD unless a field says otherwise; rates are fractions. Maps keyed by method (`rails`, `intervals`, `fee_rules`) and enums (a rail's `state`, `clients[].name`, `intervals`) grow without a new version: ignore a key or value you don't recognize, and treat a rail in an unknown state as not offered. `rails[method].offered` alone says whether a donor may use a method.",
  required: [
    "revision",
    "charges_enabled",
    "currencies",
    "currency_options",
    "sponsor",
    "clients",
    "rails",
    "intervals",
    "fee_rules",
    "coins",
    "contribution",
    "wallet_hosts",
  ],
  properties: {
    revision: {
      type: "integer",
      minimum: 0,
      description:
        "Rises whenever any other field of readiness changes, except `currency_options`.",
    },
    charges_enabled: {
      type: "boolean",
      description:
        "True when at least one rail that charges a donor online is active: `stock`, `ira_qcd` and `check` don't count.",
    },
    currencies: {
      type: "array",
      items: { type: "string", pattern: "^[A-Z]{3}$" },
      description:
        "ISO 4217 codes a donation may be made in. Which methods take each is in `currency_options` of `GET /readiness`.",
    },
    currency_options: {
      type: "array",
      description:
        "How a donation is made in each of `currencies`, in the same order. The rates are for what a donor is shown before the gift: the one that counts is stored with the gift and answered as its `usd_per_unit`. A change to a rate, `decimals`, a limit or the methods here doesn't change `revision` and isn't in `availability.changed`: read `GET /readiness` when you need them.",
      items: {
        type: "object",
        required: ["code", "decimals", "usd_per_unit", "methods"],
        properties: {
          code: { type: "string", pattern: "^[A-Z]{3}$" },
          decimals: {
            type: "integer",
            minimum: 0,
            description:
              "How many decimals the minor unit of this currency stands for in gifts, refunds and disputes: 2 in USD, 0 in JPY. It can differ from ISO 4217 (TWD is 0 here), which a payout's `arrived_amount` follows.",
          },
          usd_per_unit: USD_PER_UNIT,
          methods: {
            type: "object",
            description:
              "Keyed by method: a method that isn't here does not take this currency. It says nothing of whether the nonprofit offers the method, which is `rails[method].offered`. Amounts are in this currency's minor units. A limit that isn't known, or doesn't exist, is left out. Each crypto coin has its own minimum, checked when the payment is made. A total over the largest is 422 `above_maximum`. The payment provider can still refuse an amount within them.",
            additionalProperties: CURRENCY_LIMITS,
            properties: Object.fromEntries(
              RAILS.map((r) => [r, CURRENCY_LIMITS])
            ),
          },
        },
      },
    },
    sponsor: {
      type: "object",
      description:
        "The 501(c)(3) that receives the gift and issues the receipt.",
      required: [
        "legal_name",
        "ein",
        "address",
        "deductibility_statement",
        "terms_url",
        "privacy_url",
      ],
      properties: {
        legal_name: { type: "string" },
        ein: { type: "string" },
        address: { type: "array", items: { type: "string" } },
        deductibility_statement: { type: "string" },
        terms_url: { type: "string", format: "uri" },
        privacy_url: { type: "string", format: "uri" },
      },
    },
    clients: {
      type: "array",
      description:
        "Publishable client ids for each provider's browser SDK, for every provider that is configured, whether or not a rail on it is offered. Availability to a donor is `rails[method].offered`, never the presence of a client.",
      items: {
        type: "object",
        required: ["name", "publishable_key"],
        properties: {
          name: { type: "string", enum: ["stripe", "paypal", "chariot"] },
          publishable_key: { type: "string" },
          sdk_url: {
            type: "string",
            format: "uri",
            description:
              "The script to load for this client. Sent for PayPal, whose script Venmo also uses, and for Chariot. PayPal's live script refuses a test client id, so load the one given here. Left out for Stripe, whose script is the same for test and live keys.",
          },
        },
      },
    },
    rails: per_rail({
      type: "object",
      required: ["state", "offered"],
      properties: {
        state: {
          type: "string",
          enum: [...RAIL_STATES],
          description:
            "`active`: chargeable. `pending`: under review at the processor, not chargeable yet (`offered` is false). `inactive`: not chargeable because the platform is not configured for the rail, the nonprofit is not active, or, on card, ACH, Apple Pay and Google Pay, the nonprofit's processor account is unfinished (details or requirements outstanding) or disconnected. `unrequested`: the nonprofit has not enabled this method. On card, ACH, Apple Pay and Google Pay a nonprofit with no processor account of its own is `active` when the method is enabled and configured, as it is at checkout; an account it has only holds the rail back while it is under review (`pending`), unfinished or disconnected (`inactive`). `stock` and `ira_qcd` need no processor: they are `active` when the nonprofit is and has the method on. `check` needs none either, and a nonprofit has no setting for it: it is `active` whenever the nonprofit is. An unknown state is not offered.",
        },
        offered: { type: "boolean" },
      },
    }),
    intervals: per_rail({
      type: "array",
      description: "Recurring intervals offered; empty means one-time only.",
      items: { type: "string", enum: ["weekly", "monthly", "yearly"] },
    }),
    fee_rules: per_rail({
      type: "object",
      description:
        "The processing fee a donor covering fees adds, so the fee is still covered once it is itself charged: (base × percent + fixed_minor) / (1 − percent), where base is the gift plus any contribution to Better Giving; then at most cap_minor. When round_up_minor is present, the total (gift + contribution + fee) rounds up to the next multiple of round_up_minor. The difference goes on the fee when the donor covers fees, otherwise on the contribution. With neither a fee nor a contribution, the total stays as entered. PayPal and Venmo have no round_up_minor: there the fee is truncated to the minor unit, so a fraction of one is dropped, never rounded up. For example percent 0.029 and fixed_minor 30 on a 10000-cent gift with no contribution: (290 + 30) / 0.971 ≈ 329.6, so 330 with round_up_minor 1, or 329 when truncated.",
      required: ["percent", "fixed_minor"],
      properties: {
        percent: { type: "number", minimum: 0, maximum: 1 },
        fixed_minor: minor(
          "USD cents. For a gift in another currency, convert it at that currency's `usd_per_unit`."
        ),
        cap_minor: minor("USD cents, converted the way `fixed_minor` is."),
        round_up_minor: minor(
          "Minor units of the gift's currency the total rounds up to a multiple of: 1 on card, ACH and wallets, 100 on a DAF, which is in USD (a DAF grants whole dollars)."
        ),
      },
    }),
    coins: {
      type: "array",
      description:
        "The coins a crypto payment takes. One the crypto processor switches off is left out until it is back, but can stay listed for some minutes: a payment in it is then refused with 422 `coin_not_accepted`.",
      items: {
        type: "object",
        required: ["coin", "ticker", "name", "network", "memo_required"],
        properties: {
          coin: { type: "string" },
          ticker: { type: "string" },
          name: { type: "string" },
          network: { type: "string" },
          network_name: {
            ...NETWORK_NAME,
            description: `${NETWORK_NAME.description} An older event's \`data\` can lack it: show \`network\` then.`,
          },
          memo_required: {
            type: "boolean",
            description:
              "True when a deposit memo is mandatory for the coin; a coin whose memo is optional reads false. Readiness sends this flag only, never a memo value, so a memo that comes with a deposit is the integrator's to show the donor whatever this flag says.",
          },
          logo: { type: "string", format: "uri" },
        },
      },
    },
    contribution: {
      type: "object",
      description:
        "Suggested contributions to Better Giving, as fractions of the gift.",
      required: ["options", "starts_at"],
      properties: {
        options: {
          type: "array",
          items: { type: "number", minimum: 0, maximum: 1 },
        },
        starts_at: { type: "null", description: "Reserved; always null." },
      },
    },
    wallet_hosts: {
      type: "array",
      description: "The rows `GET /wallet-hosts` answers.",
      items: PARTNER_WALLET_HOST,
    },
  },
};

/** what `availability.changed` carries: readiness less the currencies' terms,
 * which a revision doesn't cover (`revised_part`) */
const PARTNER_AVAILABILITY = (() => {
  const { currency_options: _, ...rest } = PARTNER_READINESS.properties;
  // an event keeps the body it was written with
  const as_written = ({
    required: _,
    ...map
  }: ReturnType<typeof per_rail>) => ({
    ...map,
    description:
      "Keyed by method. An older event's `data` can lack a method: read that as not offered. Ignore a key you don't recognize.",
  });
  const properties = {
    ...rest,
    rails: as_written(rest.rails),
    intervals: as_written(rest.intervals),
    fee_rules: as_written(rest.fee_rules),
  };
  return {
    type: "object",
    description:
      "The body `GET /readiness` answers at this `revision`, without `currency_options`: read those there when you need them.",
    required: PARTNER_READINESS.required.filter((x) => x in properties),
    properties,
  };
})();

const PARTNER_BALANCE = {
  type: "object",
  required: [
    "currency",
    "as_of",
    "available_minor",
    "pending_minor",
    "savings_minor",
    "investments_minor",
    "next_payout",
    "payout_blocked",
    "payout_minimum_minor",
    "relationship",
    "manage_url",
  ],
  properties: {
    currency: { type: "string", enum: ["USD"] },
    as_of: { type: "string", format: "date-time" },
    available_minor: {
      type: "integer",
      description:
        "The part of the grant balance the next grants run will pay out, before anything the nonprofit owes is taken off, once the net of what it owes reaches `payout_minimum_minor`; else 0. What the run sends is `next_payout.amount_minor`. For a nonprofit whose payouts Better Giving staff send by hand, the run sends nothing: this is the part waiting for them to send, before anything the nonprofit owes is taken off.",
    },
    pending_minor: {
      type: "integer",
      description:
        "The rest of the grant balance: all of it while `available_minor` is 0 (the net of what the nonprofit owes is under `payout_minimum_minor`, or all taken by what is owed), and any part not ready to pay, such as a returned transfer's credit.",
    },
    savings_minor: { type: "integer" },
    investments_minor: { type: "integer" },
    next_payout: {
      type: ["object", "null"],
      required: ["date", "amount_minor"],
      properties: {
        date: { type: "string", format: "date-time" },
        amount_minor: { type: "integer" },
      },
      description:
        "What the next grants run sends: `amount_minor` is `available_minor` less what the nonprofit owes, never under `payout_minimum_minor`. Null when nothing will be sent (under the minimum, or all taken by what is owed), or when `payout_blocked` is set. For a nonprofit whose payouts Better Giving staff send by hand (`by_hand` on `GET /dashboard`, which needs the `Better-Giving-Member` header) this is set the same way, but the run sends it nothing: staff send the wire on no schedule, so don't show the date as its payout date.",
    },
    payout_blocked: {
      type: ["string", "null"],
      enum: ["inactive", "no_payout_method", "on_hold", null],
      description:
        "Why a payout would not be sent: the nonprofit is inactive, has no approved bank account, or its payouts are on hold after a transfer came back (returned, bounced, charged back or awaiting repair). Null when payouts can go out, and when no transfer is due to need a bank. For a nonprofit whose payouts Better Giving staff send by hand, only `inactive` applies, so null doesn't mean a bank is on file. The grant balance keeps its `available` or `pending` status either way. Ignore a value you don't recognize: more may be added.",
    },
    payout_minimum_minor: { type: "integer" },
    relationship: {
      type: "string",
      enum: ["grantee", "fiscally_sponsored"],
      description:
        "How the nonprofit stands with Better Giving: `fiscally_sponsored` when Better Giving is its fiscal sponsor, else `grantee`. Ignore a value you don't recognize: more may be added.",
    },
    manage_url: {
      type: "string",
      description:
        "The address of the nonprofit's payouts page on better.giving. Once the nonprofit's hosted site has opened, only Better Giving staff can open that page: anyone else signed in is sent to the site's home page.",
    },
  },
};

const PARTNER_WALLET_HOSTS = {
  type: "object",
  required: ["hosts"],
  properties: { hosts: { type: "array", items: PARTNER_WALLET_HOST } },
};

const PARTNER_ASSISTANT_CONNECTIONS = {
  type: "object",
  required: ["connections"],
  properties: {
    connections: {
      type: "array",
      items: {
        type: "object",
        required: [
          "id",
          "prefix",
          "last4",
          "app",
          "app_name",
          "allowed_by",
          "created_at",
          "last_used_at",
        ],
        properties: {
          id: { type: "string", format: "uuid" },
          prefix: {
            type: "string",
            description:
              "The first 8 characters of the connection's key. Show it with `last4` to tell two connections apart; the key itself is never sent.",
          },
          last4: {
            type: "string",
            description: "The last 4 characters of the connection's key.",
          },
          app: {
            type: ["string", "null"],
            enum: [...CONNECTOR_APP_IDS, null],
            description:
              "The AI app the connection was made from; null if it isn't known. It is a label only, not proof of which app is using the connection. Other values may be added: for one you don't recognize, show `app_name`.",
          },
          app_name: {
            type: ["string", "null"],
            description:
              "The app's name to show people, such as `Claude`; null when `app` is.",
          },
          allowed_by: {
            type: "string",
            description:
              "The name on the better.giving account of the person who allowed the connection; empty if the account has none.",
          },
          created_at: { type: "string", format: "date-time" },
          last_used_at: {
            type: ["string", "null"],
            format: "date-time",
            description:
              "When the assistant last made a request, recorded at most once a minute; null if it never has.",
          },
        },
      },
    },
  },
};

/** the `/dashboard*` answers (`$/partner/dashboard/rows.ts` builds their
 * rows): the money-only dashboard's figures, money in integer USD minor units */

/** an enum's values, written against the type they come from: a value the
 * type gains or loses fails the type check */
const values_of = <T extends string>(all: Record<T, true>) =>
  Object.keys(all) as T[];

const D_INT = { type: "integer" };
const D_STR = { type: "string" };
const D_BOOL = { type: "boolean" };
const D_TIME = { type: "string", format: "date-time" };
const D_CURSOR = {
  type: ["string", "null"],
  description: "Pass as `cursor` for the next page; null on the last page.",
};
const D_MAY_GROW = "Ignore a value you don't recognize: more may be added.";

const D_PAYOUT = {
  type: "object",
  description:
    "A payout: one gift's or withdrawal's share of the balance, for a grants run, or Better Giving staff by hand, to pay to the nonprofit's bank.",
  required: ["id", "date", "amount_minor", "source", "reference", "status"],
  properties: {
    id: D_STR,
    date: D_TIME,
    amount_minor: D_INT,
    source: { type: "string", enum: ["donation", "savings", "investments"] },
    reference: {
      type: "string",
      description: "The source's id, masked as the payouts table shows it.",
    },
    status: {
      type: "string",
      enum: values_of<PayoutStatus["type"]>({
        pending: true,
        processing: true,
        settled: true,
        bounced: true,
        returned: true,
        error: true,
        refunded: true,
        refunded_loss: true,
        cancelled: true,
        void: true,
      }),
      description: `\`pending\`: in the balance, waiting for a grants run to pay it or, for a nonprofit whose payouts Better Giving staff send by hand, for them to send it. \`processing\`: claimed by a run, on its way. \`settled\`: delivered, or nothing was sent because what the nonprofit owed took it all. \`bounced\`: its transfer went off the ordinary path; it may still be delivered or refunded. \`returned\`: the bank sent it back and the money is in the balance. \`refunded_loss\`: refunded, but the nonprofit kept the funds. \`error\`: it failed. \`refunded\`: it was refunded. \`cancelled\`: it was cancelled by hand. \`void\`: voided by staff, not counted. ${D_MAY_GROW}`,
    },
    settled_date: {
      ...D_TIME,
      description: "On a `settled` payout, when it was delivered.",
    },
    charged_back: {
      type: "boolean",
      description:
        "On a `bounced` payout only: its transfer was charged back for good.",
    },
  },
};

const D_GRANT = {
  type: "object",
  description:
    "A grant: one transfer of a grants run, or one wire Better Giving staff sent by hand.",
  required: ["id", "date", "amount_minor", "status", "charged_back"],
  properties: {
    id: D_STR,
    date: D_TIME,
    amount_minor: D_INT,
    status: {
      type: "string",
      enum: values_of<ReturnType<typeof grant_state>>({
        sending: true,
        settled: true,
        bounced: true,
        returned: true,
        repair: true,
      }),
      description: `\`sending\`: on its way. \`settled\`: delivered, or the run sent nothing because what the nonprofit owed took it all. \`bounced\`: off the ordinary path; it may still be delivered or refunded. \`returned\`: its money is back in the balance. \`repair\`: it came back and is being checked. ${D_MAY_GROW}`,
    },
    charged_back: {
      type: "boolean",
      description: "`bounced`, and charged back for good.",
    },
    deductions: {
      type: "object",
      description:
        "Only when the run recovered from the nonprofit, or paid back to it, anything owed.",
      required: ["gross_minor", "net_minor", "items"],
      properties: {
        gross_minor: D_INT,
        net_minor: D_INT,
        items: {
          type: "array",
          description: "Oldest gift first.",
          items: {
            type: "object",
            required: [
              "owed_id",
              "donation_id",
              "gift_date",
              "gift_amount",
              "gift_currency",
              "amount_minor",
            ],
            properties: {
              owed_id: {
                type: "string",
                description: "The `owed_history` row it settles.",
              },
              donation_id: D_STR,
              gift_date: D_TIME,
              gift_amount: {
                type: "number",
                description: "In `gift_currency`, major units.",
              },
              gift_currency: D_STR,
              amount_minor: {
                type: "integer",
                description: "Negative: paid back to the nonprofit.",
              },
            },
          },
        },
      },
    },
  },
};

const D_OWED = {
  type: "object",
  description:
    "What the nonprofit owed on a refunded or disputed gift, and how it was settled. Names no donor.",
  required: [
    "id",
    "donation_id",
    "gift_date",
    "gift_amount",
    "gift_currency",
    "source",
    "recorded_at",
    "state",
    "received_minor",
    "fee_processing_minor",
    "fee_dispute_minor",
    "credited_back_minor",
    "credited_back_at",
    "refund_failed_minor",
    "dispute_won_minor",
    "written_off_minor",
    "written_off_at",
    "outstanding_minor",
    "recoveries",
  ],
  properties: {
    id: D_STR,
    donation_id: {
      type: "string",
      description: "The gift's transaction id, as its receipt carries it.",
    },
    gift_date: D_TIME,
    gift_amount: {
      type: "number",
      description:
        "In `gift_currency`, major units, before tip and fee allowance.",
    },
    gift_currency: D_STR,
    source: { type: "string", enum: ["refund", "dispute"] },
    recorded_at: D_TIME,
    state: {
      type: "string",
      enum: values_of<OwedState>({
        recorded: true,
        partly_recovered: true,
        recovered: true,
        credited_back: true,
        waived: true,
      }),
      description: `\`recorded\` or \`partly_recovered\` while anything is still owed. Once nothing is owed, the first that applies of \`waived\`, then \`credited_back\`, then \`recovered\`. ${D_MAY_GROW}`,
    },
    received_minor: D_INT,
    fee_processing_minor: D_INT,
    fee_dispute_minor: D_INT,
    credited_back_minor: D_INT,
    credited_back_at: { type: ["string", "null"], format: "date-time" },
    refund_failed_minor: {
      type: "integer",
      description: "Credited back because the refund failed.",
    },
    dispute_won_minor: {
      type: "integer",
      description: "Credited back because the dispute was won.",
    },
    written_off_minor: D_INT,
    written_off_at: { type: ["string", "null"], format: "date-time" },
    outstanding_minor: {
      type: "integer",
      description: "Negative: the nonprofit is due that much back.",
    },
    recoveries: {
      type: "array",
      description:
        "What each run recovered, oldest first; negative: paid back to the nonprofit.",
      items: {
        type: "object",
        required: ["amount_minor", "at"],
        properties: { amount_minor: D_INT, at: D_TIME },
      },
    },
  },
};

const D_OWED_HISTORY = {
  type: "array",
  items: D_OWED,
  description: "On the first page only (no `cursor`): every row, newest first.",
};

const D_RETURNED = {
  type: ["object", "null"],
  required: ["count", "total_minor", "latest_date"],
  properties: {
    count: D_INT,
    total_minor: D_INT,
    latest_date: D_TIME,
  },
};

const D_HELD_RAIL = {
  type: "string",
  enum: values_of<HeldRail>({
    stripe: true,
    paypal: true,
    daf: true,
    crypto: true,
    ach: true,
    wire: true,
    stock_cheque: true,
    withdrawal: true,
  }),
  description: `The rail the money came in by. \`stock_cheque\` groups stocks, cheques, cash and employer matches; \`withdrawal\` is a savings or investments withdrawal. ${D_MAY_GROW}`,
};

const D_HELD = {
  type: ["object", "null"],
  description:
    "Pending payouts with no default bank to receive them, for a nonprofit whose Stripe account is still linked (`rails`: `stripe`) or has since been disconnected (`rails`: `none`); returns zeroed totals and empty lists when nothing is pending yet. Null otherwise, and while `by_hand` is true.",
  required: ["total_minor", "by_rail", "items", "rails"],
  properties: {
    total_minor: D_INT,
    net_minor: {
      type: "integer",
      description:
        "What a grants run would pay of `total_minor` after what the nonprofit owes, and what it is owed back. Absent when nothing is held or owed netting is off.",
    },
    by_rail: {
      type: "array",
      description: "Rails with nothing held are left out.",
      items: {
        type: "object",
        required: ["rail", "amount_minor"],
        properties: { rail: D_HELD_RAIL, amount_minor: D_INT },
      },
    },
    items: {
      type: "array",
      description: "One per pending payout, newest first.",
      items: {
        type: "object",
        required: ["rail", "date", "amount_minor"],
        properties: { rail: D_HELD_RAIL, date: D_TIME, amount_minor: D_INT },
      },
    },
    rails: {
      type: "string",
      enum: values_of<HeldRails>({ stripe: true, none: true }),
      description:
        "`stripe`: a Stripe account is linked; new card, bank and wallet donations can settle there once it is ready, but the payouts listed here still wait for a bank. `none`: Stripe has been disconnected, so only a bank added later can be paid.",
    },
  },
};

const D_BALANCE_TX = {
  type: "object",
  required: [
    "id",
    "date",
    "status",
    "account",
    "kind",
    "other",
    "direction",
    "amount_minor",
    "reference",
  ],
  properties: {
    id: D_STR,
    date: { ...D_TIME, description: "When it was last updated." },
    status: {
      type: "string",
      enum: values_of<IBalanceTx["status"]>({
        pending: true,
        final: true,
        cancelled: true,
      }),
      description: `\`pending\`: awaiting approval; it can still be cancelled. \`final\`: approved. \`cancelled\`: cancelled. ${D_MAY_GROW}`,
    },
    account: { type: "string", enum: ["savings", "investments"] },
    kind: {
      type: "string",
      enum: values_of<ReturnType<typeof balance_tx_row>["kind"]>({
        donation: true,
        interest: true,
        dividend: true,
        refund: true,
        grant: true,
        adjustment: true,
        transfer: true,
      }),
      description: `\`grant\`: a withdrawal paid out as a grant. \`transfer\`: a move between savings and investments. \`adjustment\`: a correction by staff, no money moved. ${D_MAY_GROW}`,
    },
    other: {
      type: ["string", "null"],
      enum: ["savings", "investments", "grant", null],
      description:
        "The other account of a `transfer`, `grant` for a `grant`; null for any other kind.",
    },
    direction: { type: "string", enum: ["in", "out"] },
    amount_minor: D_INT,
    reference: {
      type: "string",
      description: "The id the table shows, masked; empty when there is none.",
    },
  },
};

const D_DEPOSIT = {
  type: "object",
  description: "Where to wire money into this account.",
  required: ["memo", "bank"],
  properties: {
    memo: {
      type: "string",
      description: "The reference to send with the wire, which files it.",
    },
    bank: {
      type: "object",
      required: [
        "account_name",
        "account_number",
        "routing_number",
        "swift_code",
        "account_type",
        "bank_name",
        "bank_address",
      ],
      properties: {
        account_name: D_STR,
        account_number: D_STR,
        routing_number: D_STR,
        swift_code: D_STR,
        account_type: D_STR,
        bank_name: D_STR,
        bank_address: D_STR,
      },
    },
  },
};

const D_BANK_PENDING = {
  type: "boolean",
  description: "No default bank, and a filed one is under review.",
};

const D_BANK_IN_REVIEW = {
  type: "boolean",
  description:
    "A filed bank account is under review, with or without a default bank on file. Read a missing value as false.",
};

const D_BY_HAND = {
  type: "boolean",
  description:
    "Better Giving staff send this nonprofit's payouts by hand, on no schedule, so don't promise it a payout date. These payouts need no bank in `methods` (`GET /dashboard/banking`): staff wire to the account on file for them (manual-wire details are not returned by `/dashboard/banking`). Referral commissions still go to the default bank. Read a missing value as false.",
};

const D_METHOD_PROPS = {
  id: D_STR,
  summary: D_STR,
  status: {
    type: "string",
    enum: values_of<IBapp["status"]>({
      default: true,
      approved: true,
      "under-review": true,
      rejected: true,
    }),
    description: `\`default\`: marked to receive payouts; where more than one is marked, the most recently updated is paid. \`approved\`: approved; payouts go to it when it's the nonprofit's only approved account and none is marked \`default\`. \`under-review\`: filed and under review. \`rejected\`: reviewed and refused. ${D_MAY_GROW}`,
  },
  rejection_reason: { type: ["string", "null"] },
  created_at: D_TIME,
  updated_at: D_TIME,
  has_statement: D_BOOL,
};
const D_METHOD_REQUIRED = Object.keys(D_METHOD_PROPS);

const D_METHOD = {
  type: "object",
  required: D_METHOD_REQUIRED,
  properties: D_METHOD_PROPS,
};

const D_APPLICATION = {
  type: "object",
  description:
    "A bank account asked for over this API, waiting for confirmation. It is not a payout method yet: nothing is filed for review and no money can go to it.",
  required: [
    "id",
    "summary",
    "status",
    "created_at",
    "expires_at",
    "requested_by_me",
  ],
  properties: {
    id: D_STR,
    summary: {
      type: "string",
      description:
        "The currency and, where Wise returned an account number, its last four digits, as `methods` shows them.",
    },
    requested_by_me: {
      type: "boolean",
      description:
        "The member in `Better-Giving-Member` asked for it. Who asked is never named.",
    },
    status: {
      type: "string",
      enum: ["awaiting_confirmation"],
      description: D_MAY_GROW,
    },
    created_at: D_TIME,
    expires_at: {
      ...D_TIME,
      description:
        "72 hours after `created_at`. Unconfirmed by then, the request lapses and leaves the list.",
    },
  },
};

/** an answer from wise relayed as it came: its shape is wise's */
const D_WISE_OBJECT = { type: "object", additionalProperties: {} };

const PARTNER_DASHBOARD_BANK_CURRENCIES = {
  type: "object",
  required: ["currencies"],
  properties: {
    currencies: {
      type: "array",
      description:
        "Wise's currency list as Wise sends it: each has at least `code` and `name`.",
      items: D_WISE_OBJECT,
    },
  },
};

const PARTNER_DASHBOARD_BANK_REQUIREMENTS = {
  type: "object",
  required: ["quote_id", "requirements"],
  properties: {
    quote_id: {
      type: "string",
      description: "The quote the requirements are for; send it back on POST.",
    },
    requirements: {
      type: "array",
      description:
        "Wise's account requirements as Wise sends them (version 1.1): one entry per account `type`, its `fields` grouped with each field's `key`, `type`, `required`, `refreshRequirementsOnChange`, and `valuesAllowed` where it is a choice.",
      items: D_WISE_OBJECT,
    },
  },
};

const PARTNER_DASHBOARD_BANK_DOCUMENT = {
  type: "object",
  required: ["document_id"],
  properties: {
    document_id: {
      type: "string",
      description: "Opaque. Send it as an application's `document_id`.",
    },
  },
};

const PARTNER_DASHBOARD_BANK_APPLICATION = {
  type: "object",
  required: ["application"],
  properties: { application: D_APPLICATION },
};

const PARTNER_DASHBOARD_BANK_DEFAULT = {
  type: "object",
  required: ["method"],
  properties: { method: D_METHOD },
};

const PARTNER_DASHBOARD_BANK_DELETED = {
  type: "object",
  required: ["deleted"],
  properties: { deleted: { type: "boolean", enum: [true] } },
};

const D_EARNING = {
  type: "object",
  description: "A gift to a referred nonprofit. Names no donor.",
  required: ["id", "date", "nonprofit", "status"],
  properties: {
    id: D_STR,
    date: D_TIME,
    nonprofit: {
      type: "object",
      required: ["id", "name"],
      properties: {
        id: { type: ["integer", "null"] },
        name: { type: ["string", "null"] },
      },
    },
    status: {
      type: "string",
      enum: values_of<ReturnType<typeof earning_row>["status"]>({
        pending: true,
        refunded: true,
        cancelled: true,
      }),
      description: `\`refunded\`: the gift was refunded. \`cancelled\`: a duplicate gift that was cancelled. \`pending\`: the gift was neither refunded nor a cancelled duplicate; it does not say whether any commission on it has been paid. ${D_MAY_GROW}`,
    },
  },
};

const D_REF_PAYOUT = {
  type: "object",
  required: ["id", "date", "amount_minor", "status"],
  properties: {
    id: D_STR,
    date: D_TIME,
    amount_minor: D_INT,
    status: {
      type: "string",
      enum: values_of<ReturnType<typeof referral_payout_row>["status"]>({
        paid: true,
        returned: true,
        error: true,
        recovered: true,
      }),
      description: `\`paid\`: sent (a sent transfer later charged back still reads \`paid\` until staff settle it). \`returned\`: the transfer's money came back, and it is not counted in \`paid_minor\`. \`error\`: it failed (see \`error\`). \`recovered\`: nothing was sent, the commission having gone to what the nonprofit owed. ${D_MAY_GROW}`,
    },
    error: { type: "string", description: "On an `error` payout only." },
  },
};

const D_BALANCES = {
  type: "object",
  description:
    "The nonprofit's three balances: grants waiting for payout, savings, and what its investment units are worth.",
  required: ["grants_minor", "savings_minor", "investments_minor"],
  properties: {
    grants_minor: D_INT,
    savings_minor: D_INT,
    investments_minor: D_INT,
  },
};

const D_PCT = { type: "integer", minimum: 0, maximum: 100 };

const D_ALLOCATION = {
  type: "object",
  description:
    "How a gift's net, after fees, is split across the three balances, in whole percents that sum to 100. Never set, it reads 100 to grants and 0 to the others. Gifts that settle to the linked Stripe account are not split: each pays out whole.",
  required: ["grants_pct", "savings_pct", "investments_pct"],
  properties: {
    grants_pct: {
      ...D_PCT,
      description: "The part held as grants, waiting for payout.",
    },
    savings_pct: { ...D_PCT, description: "The part kept in savings." },
    investments_pct: { ...D_PCT, description: "The part invested." },
  },
};

const PARTNER_DASHBOARD = {
  type: "object",
  required: [
    "as_of",
    "currency",
    "balances",
    "next_payout_date",
    "payout_minimum_minor",
    "payout_to",
    "bank_pending",
    "returned",
    "bounced",
    "hold",
    "recent_payouts",
    "recent_grants",
    "allocation",
  ],
  properties: {
    as_of: D_TIME,
    currency: { type: "string", enum: ["USD"] },
    balances: D_BALANCES,
    next_payout_date: {
      ...D_TIME,
      description:
        "When the grants run next pays out. Not this nonprofit's payout date while `by_hand` is true.",
    },
    payout_minimum_minor: D_INT,
    payout_to: {
      type: "object",
      required: ["kind"],
      properties: {
        kind: {
          type: "string",
          enum: values_of<TPayoutTo["kind"]>({
            bank: true,
            stripe: true,
            none: true,
          }),
          description: `\`bank\`: the default bank. \`stripe\`: the linked Stripe account, which takes Stripe donations only. \`none\`: nowhere until a bank is added. While \`by_hand\` is true, \`kind\` does not say where a manual wire goes, and \`none\` does not mean a bank is needed for one. Staff wire to the account on file for these payouts, which can differ from \`bank\`. ${D_MAY_GROW}`,
        },
        summary: { type: "string", description: "On `bank` only." },
        ready: {
          type: "boolean",
          description: "On `stripe` only: the account can be paid.",
        },
      },
    },
    bank_pending: D_BANK_PENDING,
    bank_in_review: D_BANK_IN_REVIEW,
    by_hand: D_BY_HAND,
    returned: {
      ...D_RETURNED,
      description:
        "Payouts the bank sent back. For automatic payouts, a different bank account must be approved or made the default before another attempt. While `by_hand` is true, the money goes back to pending for the next wire and no new bank is needed. `latest_date` is the latest such payout's own `date`. Null when none.",
    },
    bounced: {
      ...D_RETURNED,
      description:
        "Payouts whose transfer bounced and is neither delivered, refunded, nor charged back; `latest_date` is when the latest transfer was sent. Still reported while `by_hand` is true, without setting a `bounced` hold. Null when none.",
    },
    hold: {
      type: ["object", "null"],
      description:
        "Why automatic payouts are held after a transfer came back. Null when no hold applies. While `by_hand` is true, no earlier transfer holds the next wire: `hold` is null for a `returned` or `bounced` one, and `awaiting_repair` or `charged_back` appears only while that transfer is the latest unresolved return and no different default bank has been approved or made default since it was sent (it still appears with no default bank on file, when the default bank is the same recipient, or when the transfer's recipient was not recorded).",
      required: ["kind"],
      properties: {
        kind: {
          type: "string",
          enum: values_of<NonNullable<ReturnType<typeof hold_row>>["kind"]>({
            awaiting_repair: true,
            charged_back: true,
            bounced: true,
            returned: true,
          }),
          description: `\`awaiting_repair\`: it came back and is being checked, nothing credited yet. \`charged_back\`: charged back for good. ${D_MAY_GROW}`,
        },
        amount_minor: {
          type: "integer",
          description:
            "On `awaiting_repair` and `charged_back` only: the transfer's amount.",
        },
        date: {
          ...D_TIME,
          description:
            "On `awaiting_repair` and `charged_back` only: when the transfer went out.",
        },
      },
    },
    recent_payouts: {
      type: "array",
      description: "The three latest.",
      items: D_PAYOUT,
    },
    recent_grants: {
      type: "array",
      description: "The three latest, without `deductions`.",
      items: D_GRANT,
    },
    allocation: D_ALLOCATION,
  },
};

const PARTNER_DASHBOARD_PAYOUTS = {
  type: "object",
  required: ["payouts", "next_cursor", "has_bank", "bank_pending"],
  properties: {
    payouts: {
      type: "array",
      description:
        "Newest first. While `held` holds money, its pending payouts are left out of every page.",
      items: D_PAYOUT,
    },
    next_cursor: D_CURSOR,
    has_bank: { type: "boolean", description: "A default bank is on file." },
    bank_pending: D_BANK_PENDING,
    bank_in_review: D_BANK_IN_REVIEW,
    by_hand: D_BY_HAND,
    held: {
      ...D_HELD,
      description: `On the first page only (no \`cursor\`). ${D_HELD.description}`,
    },
    stripe_sent: {
      type: ["object", "null"],
      description:
        "On the first page only (no `cursor`): transfers to the linked Stripe account. Null when there is none to show.",
      required: [
        "items",
        "truncated",
        "unsent",
        "unsent_truncated",
        "on_stripe",
        "connected",
      ],
      properties: {
        items: {
          type: "array",
          items: {
            type: "object",
            required: ["id", "date", "amount_minor", "standing"],
            properties: {
              id: D_STR,
              date: D_TIME,
              amount_minor: D_INT,
              standing: {
                type: "object",
                required: ["kind"],
                properties: {
                  kind: {
                    type: "string",
                    enum: values_of<TSentStanding["kind"]>({
                      paid: true,
                      partial: true,
                      reversed: true,
                      kept: true,
                      repaid: true,
                      unknown: true,
                    }),
                    description: `\`partial\`: part reversed (\`reversed_minor\`). \`kept\`: the gift was refunded and Stripe refused to reverse what the nonprofit owes back, so it stayed in the account. \`repaid\`: \`kept\`, and nothing is owed any more. \`unknown\`: Stripe could not be read. ${D_MAY_GROW}`,
                  },
                  reversed_minor: {
                    type: "integer",
                    description: "On `partial` only.",
                  },
                },
              },
            },
          },
        },
        truncated: {
          type: "boolean",
          description: "Older transfers exist than `items` holds.",
        },
        unsent: {
          type: "array",
          description: "Routed donations no transfer has paid yet.",
          items: {
            type: "object",
            required: ["id", "date", "amount_minor", "kind"],
            properties: {
              id: D_STR,
              date: D_TIME,
              amount_minor: D_INT,
              kind: {
                type: "string",
                enum: values_of<TUnsentKind>({
                  sending: true,
                  not_sent: true,
                }),
                description: `\`not_sent\`: waited too long for its transfer. ${D_MAY_GROW}`,
              },
            },
          },
        },
        unsent_truncated: {
          type: "boolean",
          description: "Older unsent donations exist than `unsent` holds.",
        },
        on_stripe: {
          type: "boolean",
          description:
            "A card, bank or wallet donation made now settles to the Stripe account.",
        },
        connected: {
          type: "boolean",
          description: "An account is linked and not disconnected.",
        },
      },
    },
  },
};

const PARTNER_DASHBOARD_GRANTS = {
  type: "object",
  required: ["grants", "next_cursor"],
  properties: {
    grants: { type: "array", description: "Newest first.", items: D_GRANT },
    next_cursor: D_CURSOR,
    owed_history: D_OWED_HISTORY,
  },
};

const PARTNER_DASHBOARD_SAVINGS = {
  type: "object",
  required: ["balance_minor", "transactions", "next_cursor", "deposit"],
  properties: {
    balance_minor: D_INT,
    transactions: {
      type: "array",
      description:
        "Newest first by when each was recorded; a row's `date` is when it last changed, so dates can run out of order.",
      items: D_BALANCE_TX,
    },
    next_cursor: D_CURSOR,
    deposit: D_DEPOSIT,
  },
};

const PARTNER_DASHBOARD_INVESTMENTS = {
  type: "object",
  required: [
    "balance_minor",
    "fund",
    "performance",
    "transactions",
    "next_cursor",
    "deposit",
  ],
  properties: {
    balance_minor: {
      type: "integer",
      description:
        "The value of the nonprofit's units at today's unit price, in USD minor units.",
    },
    fund: {
      type: "object",
      required: ["composition"],
      properties: {
        composition: {
          type: "array",
          description:
            "Each category's share of the fund, largest first; a category with none is left out.",
          items: {
            type: "object",
            required: ["category", "pct"],
            properties: {
              category: {
                type: "string",
                enum: values_of<TickerCategory | "other">({
                  equities: true,
                  fixed_income: true,
                  crypto: true,
                  commodities: true,
                  cash: true,
                  other: true,
                }),
                description: D_MAY_GROW,
              },
              pct: {
                type: "number",
                minimum: 0,
                maximum: 100,
                description: "Percent, 0 to 100.",
              },
            },
          },
        },
      },
    },
    performance: {
      type: "object",
      description:
        "The nonprofit's own return over about the last 13 weeks. The same on every page of transactions. A withdrawal counts here once it is approved, while `balance_minor` drops as soon as it is requested.",
      required: ["total_return", "points"],
      properties: {
        total_return: {
          type: ["number", "null"],
          description:
            "Gain or loss over the amount invested, as a fraction: 0.05 is 5% and -0.05 is a 5% loss. Null when there is no return to show, such as when the nonprofit holds no investments.",
        },
        points: {
          type: "array",
          description:
            "Chart points, oldest first: up to one a week, then the latest. The latest can repeat the last week's date. Empty when the nonprofit held no investments at any of them.",
          items: {
            type: "object",
            required: ["date", "value_minor", "invested_minor"],
            properties: {
              date: D_TIME,
              value_minor: {
                type: "integer",
                description:
                  "What the investments were worth on that date, in USD minor units.",
              },
              invested_minor: {
                type: "integer",
                description:
                  "The value at the start of the period, plus what was added since, dividends included, minus withdrawals, in USD minor units. Below zero once withdrawals pass what was put in.",
              },
            },
          },
        },
      },
    },
    transactions: {
      type: "array",
      description:
        "Newest first by when each was recorded; a row's `date` is when it last changed, so dates can run out of order.",
      items: D_BALANCE_TX,
    },
    next_cursor: D_CURSOR,
    deposit: D_DEPOSIT,
  },
};

const PARTNER_DASHBOARD_BANKING = {
  type: "object",
  required: [
    "methods",
    "has_bank",
    "bank_pending",
    "stripe",
    "held",
    "pending_applications",
  ],
  properties: {
    methods: {
      type: "array",
      description: "The bank accounts filed, at most ten.",
      items: D_METHOD,
    },
    pending_applications: {
      type: "array",
      description:
        "Bank accounts asked for over this API and still waiting for confirmation, newest first. Lapsed ones are left out.",
      items: D_APPLICATION,
    },
    has_bank: { type: "boolean", description: "A default bank is on file." },
    bank_pending: D_BANK_PENDING,
    bank_in_review: D_BANK_IN_REVIEW,
    by_hand: D_BY_HAND,
    stripe: {
      type: ["object", "null"],
      description:
        "The Stripe account, where routing to Stripe is on. Null when it is off.",
      required: ["status"],
      properties: {
        status: {
          type: "string",
          enum: values_of<TConnectStatus>({
            not_connected: true,
            incomplete: true,
            pending: true,
            ready: true,
            disconnected: true,
          }),
          description: `\`incomplete\`: details or requirements outstanding. \`pending\`: under review at Stripe. ${D_MAY_GROW}`,
        },
        ineligible: {
          type: "object",
          description:
            "Only when the nonprofit can never route to Stripe; `status` is then `not_connected`.",
          required: ["reason"],
          properties: {
            reason: {
              type: "string",
              enum: values_of<TConnectIneligibility["reason"]>({
                fiscal_sponsored: true,
                country: true,
              }),
              description: D_MAY_GROW,
            },
            hq_country: {
              type: "string",
              description: "On `country` only.",
            },
          },
        },
      },
    },
    held: D_HELD,
  },
};

const PARTNER_DASHBOARD_BANK_METHOD = {
  type: "object",
  required: [...D_METHOD_REQUIRED, "account", "account_unavailable"],
  properties: {
    ...D_METHOD_PROPS,
    account: {
      type: ["object", "null"],
      description: "The account's details from Wise. Null when Wise is down.",
      required: [
        "currency",
        "country",
        "recipient_name",
        "account_type",
        "legal_entity_type",
        "fields",
      ],
      properties: {
        currency: D_STR,
        country: D_STR,
        recipient_name: { type: ["string", "null"] },
        account_type: D_STR,
        legal_entity_type: {
          type: "string",
          enum: values_of<V2RecipientAccount["legalEntityType"]>({
            PERSON: true,
            BUSINESS: true,
          }),
        },
        fields: {
          type: "array",
          description: "The account's details as Wise labels them.",
          items: {
            type: "object",
            required: ["label", "value"],
            properties: { label: D_STR, value: D_STR },
          },
        },
      },
    },
    account_unavailable: {
      type: "boolean",
      description: "Wise could not be read, so `account` is null.",
    },
  },
};

const PARTNER_DASHBOARD_REFERRALS = {
  type: "object",
  description:
    "Until the nonprofit is issued a referral id, `referral_id`, `referral_link`, `payout_to_summary` and `payout_minimum_minor` are null, the lists are empty, and the other figures are 0.",
  required: [
    "referral_id",
    "referral_link",
    "referred",
    "pending_minor",
    "payout_to_summary",
    "paid_minor",
    "payout_minimum_minor",
    "recent_earnings",
  ],
  properties: {
    referral_id: { type: ["string", "null"] },
    referral_link: { type: ["string", "null"], format: "uri" },
    referred: {
      type: "array",
      description: "The nonprofits it referred.",
      items: {
        type: "object",
        required: ["id", "name", "until", "total_minor"],
        properties: {
          id: D_INT,
          name: D_STR,
          until: {
            type: ["string", "null"],
            format: "date-time",
            description: "When the referral ends; null when it does not.",
          },
          total_minor: {
            type: "integer",
            description: "Commission earned on it to date.",
          },
        },
      },
    },
    pending_minor: {
      type: "integer",
      description: "Commission earned, not yet paid.",
    },
    payout_to_summary: {
      type: ["string", "null"],
      description: "The default bank commissions go to; null when none.",
    },
    paid_minor: {
      type: "integer",
      description: "Commission paid to date; a returned payout is left out.",
    },
    payout_minimum_minor: {
      type: ["integer", "null"],
      description:
        "The least a commission payout sends; null with no default bank.",
    },
    recent_earnings: {
      type: "array",
      description: "The four latest.",
      items: D_EARNING,
    },
  },
};

const PARTNER_DASHBOARD_EARNINGS = {
  type: "object",
  required: ["earnings", "next_cursor"],
  properties: {
    earnings: {
      type: "array",
      description: "Newest first; empty until the nonprofit has a referral id.",
      items: D_EARNING,
    },
    next_cursor: D_CURSOR,
  },
};

const PARTNER_DASHBOARD_REF_PAYOUTS = {
  type: "object",
  required: ["payouts", "next_cursor"],
  properties: {
    payouts: {
      type: "array",
      description: "Newest first; empty until the nonprofit has a referral id.",
      items: D_REF_PAYOUT,
    },
    next_cursor: D_CURSOR,
    owed_history: D_OWED_HISTORY,
  },
};

const PARTNER_DASHBOARD_PAYOUT_MINIMUM = {
  type: "object",
  required: ["payout_minimum_minor"],
  properties: { payout_minimum_minor: D_INT },
};

const PARTNER_DASHBOARD_ALLOCATION = {
  type: "object",
  required: ["allocation"],
  properties: { allocation: D_ALLOCATION },
};

const PARTNER_DASHBOARD_TRANSFER = {
  type: "object",
  required: ["transfer", "balances"],
  properties: {
    transfer: {
      ...D_BALANCE_TX,
      description:
        "The move out of the account named by `from`, as that account's table shows it.",
    },
    balances: D_BALANCES,
  },
};

const PARTNER_DASHBOARD_WITHDRAWAL = {
  type: "object",
  required: ["withdrawal", "balances"],
  properties: {
    withdrawal: {
      ...D_BALANCE_TX,
      description:
        "The withdrawal out of the account named by `from`, as that account's table shows it.",
    },
    payout: {
      ...D_PAYOUT,
      description:
        "On a savings withdrawal only: the pending payout it made at once. An investments withdrawal carries none; its payout comes on approval.",
    },
    balances: D_BALANCES,
  },
};

/** every `/dashboard*` call names the person signed in on the site */
const MEMBER_HEADER_PARAM = {
  name: "Better-Giving-Member",
  in: "header",
  required: true,
  description:
    "The email of the person signed in on the hosted site. It must appear in the site's most recent `PUT /members` list with `money: true`, else 403 `member_forbidden`. Never logged or echoed.",
  schema: { type: "string", format: "email", maxLength: 254 },
};

const DASH_PAGE_PARAMS = [
  MEMBER_HEADER_PARAM,
  {
    name: "limit",
    in: "query",
    required: false,
    description: "Rows per page, 1 to 50 (default 20).",
    schema: { type: "integer", minimum: 1, maximum: 50 },
  },
  {
    name: "cursor",
    in: "query",
    required: false,
    description: "The previous answer's `next_cursor`.",
    schema: { type: "string" },
  },
];

/** every partner answer is `no-store` (`$/partner/problem.ts`, and the
 * route's own 200), except a token estimate's 200, which sets its own: it is
 * the same for every nonprofit; a 401 and a 429 add a header of their own */
const NO_STORE = {
  "Cache-Control": {
    description: "Never cached.",
    schema: { type: "string", enum: ["no-store"] },
  },
};

const PARTNER_HEADERS: Record<number, Json> = {
  401: {
    "WWW-Authenticate": {
      description: "The scheme the key goes in.",
      schema: { type: "string", enum: ["Bearer"] },
    },
  },
  429: {
    "Retry-After": {
      description: "Seconds until the key's or donor address's window resets.",
      schema: { type: "integer", minimum: 0 },
    },
  },
  503: {
    "Retry-After": {
      description: "Seconds to wait before retrying the same request.",
      schema: { type: "integer", minimum: 0 },
    },
  },
};

/** what each status means on the partner surface, where 400 is a request to
 * fix and 422 one this nonprofit or amount can't take */
const PARTNER_STATUS_TEXT: Record<number, string> = {
  400: "The request is invalid; `errors` names each field.",
  401: "The API key is missing, malformed or revoked.",
  403: "The person named by `Better-Giving-Member` is not on the site's member list with money access (`member_forbidden`).",
  404: "Nothing matches this request.",
  409: "The `gift_id` was already used with a different amount, currency, method, interval, donor page, donor email, authorization or contribution choice (`contribution_offered`), or for a one-time payment.",
  410: "The DAF authorization has expired (`authorization_expired`), or the events cursor is older than the 90 days events are kept or past the newest event (`cursor_expired`, whose `detail` names the newest `seq`).",
  422: "The nonprofit or amount can't take this: `unsupported`, `unprocessable`, `below_minimum` (with `minimum_minor`, unless the payment provider refused the amount: then `detail` carries its refusal) or `above_maximum`.",
  429: "Too many requests. Wait for `Retry-After`, then retry.",
  500: "Better Giving hit an error.",
  502: "A payment provider (Stripe, PayPal, the DAF provider or the crypto processor) refused this request, and Better Giving has been told. The `gift_id` is free. The refusal is usually Better Giving's to fix (its provider credentials or settings), so repeating the same request can succeed once it has, but not before.",
  503: "Retry the same request after `Retry-After` seconds. The request is still being made (by another attempt of the same `gift_id` or of the same DAF authorization), or a payment provider timed out, dropped the connection or sent a reply that could not be read (the request may have run: send the same one again to find it), was rate limited, answered 5xx or reported the request still running. A Stripe 5xx, a crypto processor or price that is not answering, or a crypto deposit that stopped being watched before its answer was sent, gives the `gift_id` back and answers `Retry-After: 5`; every other cause holds it, with `Retry-After` of up to 120 seconds.",
};

/** `POST /payments` alone takes a `coin` or a pledge */
const PAYMENT_STATUS_TEXT: Record<number, string> = {
  ...PARTNER_STATUS_TEXT,
  409: "The `gift_id` was already used with a different amount, currency, method, coin, ticker, shares, custodian, donor email, authorization or contribution choice (`contribution_offered`), or for a recurring gift.",
  422: "The nonprofit or amount can't take this: `unsupported`, `coin_not_accepted`, `below_minimum` (with `minimum_minor`, unless the payment provider refused the amount: then `detail` carries its refusal) or `above_maximum`.",
};

const partner_problems_as = (
  text: Record<number, string>,
  ...statuses: number[]
) =>
  Object.fromEntries(
    statuses.map((s) => [
      s,
      {
        ...error_response(s, "application/problem+json", "PartnerProblem"),
        description: text[s],
        headers: { ...NO_STORE, ...PARTNER_HEADERS[s] },
      },
    ])
  );

const partner_problems = (...statuses: number[]) =>
  partner_problems_as(PARTNER_STATUS_TEXT, ...statuses);

/** for a call only the nonprofit's own hosted site may make */
const SITE_STATUS_TEXT: Record<number, string> = {
  ...PARTNER_STATUS_TEXT,
  401: "The API key is missing, malformed or revoked, it isn't the key of the nonprofit's own hosted site, or Better Giving has that site marked as failed (`key_invalid`).",
};

const site_problems = (...statuses: number[]) =>
  partner_problems_as(SITE_STATUS_TEXT, ...statuses);

const RECEIPT_MESSAGE = {
  type: "object",
  required: ["message"],
  properties: {
    message: {
      type: ["string", "null"],
      description:
        "Plain text with `\\n` line breaks. Null when there is none.",
    },
  },
};

/** a partner payment's four parts, integer minor units of `currency` */
const PARTNER_AMOUNT = {
  type: "object",
  required: [
    "gift",
    "gift_fee_cover",
    "contribution",
    "contribution_fee_cover",
  ],
  properties: {
    gift: { type: "integer", minimum: 0 },
    gift_fee_cover: { type: "integer", minimum: 0 },
    contribution: { type: "integer", minimum: 0 },
    contribution_fee_cover: { type: "integer", minimum: 0 },
  },
};

const PAYMENT_AMOUNT_USD = {
  ...PARTNER_AMOUNT,
  description:
    "`amount` in USD cents, at `usd_per_unit`. The total is rounded to the cent, then every part but `gift`, which takes the rounding: the four parts add up to the total exactly. The same as `amount` on a payment in USD. An older event's `data` can lack it.",
};

const PAYMENT_USD_PER_UNIT = {
  ...USD_PER_UNIT,
  description:
    "US dollars for one unit of `currency`, as decimal text: the rate stored when the payment was made, which never changes. Each collection of a recurring gift has its own. `1` in USD. An older event's `data` can lack it.",
};

/** what a pledge's answer tells the donor (`transfer_of` in
 * `$/partner/pledge.ts`) */
const PARTNER_TRANSFER = {
  type: "object",
  description:
    "Where the donor of a `stock`, `ira_qcd` or `check` pledge sends it or has it sent. It is worked out on every answer, a replay's included: show it from the answer rather than storing it. `stock` carries `ticker`, `shares`, `deliver_to`, `dtc_number`, `account_number` and `account_name`; `ira_qcd` carries `amount_minor`, `payee_name` and `mailing_address`; `check` carries the same and `memo`.",
  required: ["reference", "contact_email", "ein"],
  properties: {
    reference: {
      type: "string",
      description:
        "What the donor quotes to their broker or custodian. On a `check` it is already in `memo`.",
    },
    contact_email: {
      type: "string",
      format: "email",
      description:
        "Better Giving's address, for the donor to CC when they write to their broker or custodian. On a `check` it is where the donor can write with a question.",
    },
    ein: { type: "string" },
    ticker: { type: "string" },
    shares: {
      type: "string",
      description: "The whole transfer, `contribution_shares` included.",
    },
    contribution_shares: { type: "string" },
    deliver_to: { type: "string" },
    dtc_number: { type: "string" },
    account_number: { type: "string" },
    account_name: { type: "string" },
    amount_minor: minor(
      "The whole IRA distribution or check, in USD cents, the contribution included."
    ),
    custodian: { type: "string" },
    payee_name: { type: "string" },
    mailing_address: { type: "array", items: { type: "string" } },
    memo: {
      type: "string",
      description:
        "What the donor writes on the check's memo line, so that Better Giving's staff can match it: `reference`, then the nonprofit's name, or `reference` alone when it is that name.",
    },
  },
};

const FEE_USD = {
  type: "string",
  pattern: "^-?[0-9]+(?:[.][0-9]+)?$",
  examples: ["1.5"],
};

/** the request's parts in usd, on the answer that makes the gift */
const ASKED_IN_USD = {
  amount_usd: {
    ...PARTNER_AMOUNT,
    description:
      "The request's `amount` in USD cents, at `usd_per_unit`, with the rounding on `gift`. A replay answers the same figures, except on a pledge that has arrived: that one answers what was received, as `GET /payments/{id}` does.",
  },
  usd_per_unit: {
    ...USD_PER_UNIT,
    description:
      "US dollars for one unit of the request's `currency`, as decimal text, stored with the gift. `1` in USD. On a recurring gift it is the first collection's: each later one has its own.",
  },
};

const PARTNER_PAYMENT = {
  type: "object",
  required: [
    "id",
    "gift_id",
    "status",
    "method",
    "amount",
    "currency",
    "fee",
    "occurred_at",
  ],
  properties: {
    id: { type: "string" },
    gift_id: { type: "string" },
    recurring_id: {
      type: "string",
      description: "The recurring gift this payment is a collection of.",
    },
    status: {
      type: "string",
      enum: ["pending", "succeeded", "refunded", "failed", "cancelled"],
      description:
        "`refunded` is a payment that settled and was then taken back whole, by refunds, lost disputes or both; a dispute still open doesn't change the status. One refunded before it ever settled reads `failed`. It can still read `refunded` after a `refund_failed` or `dispute_won` undid that, so read what was taken back in the reversals, not here. A bank debit that fails after the donor gave but before it settles (the bank returned it, or its small-deposit check failed) reads `failed` too, while a bank account refused with the form still open leaves the payment `pending`. A PayPal payment the donor approved but PayPal refused to collect because of how they were paying, or held and later denied, also reads `failed`: Better Giving never tries to collect that order again, even if the donor approves it once more. A debit the bank returns after it settled is a dispute instead (`payment.disputed`, then `payment.dispute_closed`; the opening can go unsent if the close is recorded first), and the payment reads `refunded` once the dispute is lost. A `failed` payment that is collected after all turns `succeeded`, and `payment.settled` is sent.",
    },
    method: { type: "string" },
    amount: PARTNER_AMOUNT,
    currency: { type: "string" },
    amount_usd: PAYMENT_AMOUNT_USD,
    usd_per_unit: PAYMENT_USD_PER_UNIT,
    fee: {
      type: ["integer", "null"],
      description: "Always null. Read `fees_usd`.",
    },
    net_usd: {
      type: ["string", "null"],
      pattern: "^-?[0-9]+(?:[.][0-9]+)?$",
      examples: ["94.9875"],
      description:
        "The nonprofit's share after fees, as a decimal string in US dollars whatever the payment's currency. On a payment in another currency it comes from the dollars the payment provider exchanged the payment for, so it can't be worked out from `amount_usd`, which is at `usd_per_unit`. It is not rounded to cents. To show each balance's amount as the nonprofit's Donations page on better.giving does, multiply this value by each `allocation` percentage, then truncate each result to two decimal places. A share sent to the nonprofit's own Stripe account (`stripe_payout`) has no split: truncate the whole value the same way. A refund or lost dispute does not by itself lower this value. Null until the payment settles and its share is distributed (`payment.updated` says when). An older event's `data` can lack it: read that as null.",
    },
    fees_usd: {
      type: ["object", "null"],
      description:
        "The fees on the nonprofit's share, in US dollars whatever the payment's currency: the same fees the nonprofit's Donations page on better.giving shows. Each amount is a decimal string, not rounded to cents, and `0` when that fee was not charged. A refund or lost dispute does not by itself change them. Null until the payment settles and its share is distributed (`payment.updated` says when). An older event's `data` can lack it: read that as null.",
      required: [
        "base",
        "fiscal_sponsorship",
        "processing",
        "processing_covered_by_donor",
      ],
      properties: {
        base: { ...FEE_USD, description: "Better Giving's fee." },
        fiscal_sponsorship: {
          ...FEE_USD,
          description: "The fee for a fiscally sponsored nonprofit.",
        },
        processing: {
          ...FEE_USD,
          description:
            "The gift's part of the payment processor's fee, without the parts on a contribution or on the fee cover. It is stated even when the donor covered it.",
        },
        processing_covered_by_donor: {
          type: "boolean",
          description:
            "True when the donor paid extra to cover the processing fee, so `net_usd` is not lowered by `processing`.",
        },
      },
    },
    occurred_at: {
      type: "string",
      format: "date-time",
      description:
        "When the gift was made, once the payment has settled: when the card or bank account was charged, when the PayPal payment was captured, the day a donor-advised fund's grant completed, when a crypto deposit settled, or the day a stock gift, an IRA gift or a check was received. Each recurring collection has its own date; for a card or bank account it is when the bill was made, which can be days before a retried charge succeeds. A refund or a dispute doesn't change it; the reversal has a date of its own. Until the payment settles, it is when the payment last changed.",
    },
    arrival: {
      type: "object",
      description:
        "A paid crypto payment's deposit. `amount` is then the four parts restated in proportion to what arrived, at the rate `valued_by` names: `arrival_rate` when the coin was valued as it arrived, `processor_estimate` when it was valued at the quote the payment was made with (the rate was unavailable, or staff settled it). A second deposit to one address is a payment of its own, with the same `gift_id`, naming the first payment's id in `repeat_of`.",
      required: ["coin", "coin_amount", "valued_by", "repeat_of"],
      properties: {
        coin: { type: "string" },
        coin_amount: { type: "string", description: "A decimal string." },
        valued_by: {
          type: "string",
          enum: ["arrival_rate", "processor_estimate"],
        },
        repeat_of: { type: ["string", "null"] },
      },
    },
    allocation: {
      ...D_ALLOCATION,
      type: ["object", "null"],
      description:
        "How this payment's net, after fees, was split across the nonprofit's three balances, in whole percents that sum to 100, as it settled: a later change to the dashboard's allocation does not alter it. Null until the payment settles and its share is distributed (`payment.updated` says when), and null for a share sent to the nonprofit's own Stripe account (`stripe_payout`). An older event's `data` can lack it: read that as null.",
    },
    stripe_payout: {
      type: ["string", "null"],
      enum: ["sending", "paid", "not_sent", "reversed", "kept", "repaid", null],
      description:
        "For a share sent to the nonprofit's own Stripe account, how far it got: `sending` until the transfer is made; `paid` once it reached the account; `not_sent` when no transfer was made within 24 hours of the charge, or of the bill for a recurring collection, or when a refund or lost dispute came before any transfer (a bank payment, which succeeds days after its charge, or a collection retried days after its bill, reads `not_sent` until its transfer is made); `reversed` when a refund or lost dispute took the transfer back; `kept` when the refund or lost dispute could not take it back and the nonprofit owes the amount to Better Giving; and `repaid` once nothing is owed. Null for a share Better Giving holds (`allocation`) and until the share is distributed. `payment.updated` fires once when `sending` turns `not_sent` after 24 hours and once when a grants run recovery, staff credit or write-off moves `kept` to `repaid`. A refund or dispute sends its own event, not `payment.updated`, even when it moves `stripe_payout` (its own event's `data` has no `stripe_payout`): read the payment for its current state. An older event's `data` can lack it: read that as null.",
    },
  },
};

/** `payment.updated`'s `data` (`emit_payment_updated`): the payment as
 * `GET /payments/{id}` reads it */
const PARTNER_PAYMENT_UPDATED = {
  ...PARTNER_PAYMENT,
  description:
    "The payment as `GET /payments/{id}` reads it, after its share changed: it was distributed (`allocation` or `stripe_payout` set); its transfer to the nonprofit's own Stripe account was made (`paid`); no transfer was made within 24 hours (`sending` to `not_sent`); a grants run recovery, staff credit or write-off settled an owed amount (`kept` to `repaid`); or a refused transfer left the share with Better Giving (`allocation` set, `stripe_payout` null). A share is distributed shortly after its payment settles, so `payment.settled` usually carries `net_usd`, `fees_usd`, `allocation` and `stripe_payout` null and this event follows it. Each change is sent once. A refund or dispute sends its own event, not this one, even when it moves `stripe_payout`: read the payment for its current state. An endpoint takes the types stored on it, so one whose `types` do not list `payment.updated` needs it added (`PATCH /webhook-endpoints/{id}`).",
};

/** a payment event's `data` (`$/partner/payment-events.ts`): the payment
 * as `GET /payments/{id}` reads it, with the outcome the event reports */
const PARTNER_PAYMENT_EVENT = {
  ...PARTNER_PAYMENT,
  description:
    "The payment as `GET /payments/{id}` reads it, except that `status` is the outcome this event reports (`succeeded`, `failed` or `cancelled`) whatever the payment has moved to since.",
  properties: {
    ...PARTNER_PAYMENT.properties,
    status: { type: "string", enum: ["succeeded", "failed", "cancelled"] },
    reason: {
      type: "string",
      description:
        "On `payment.expired`: `deposit_expired` (nothing arrived on a crypto deposit by its `valid_until`), `order_voided` (a PayPal order closed before it was captured, approved or not), `grant_canceled` (the DAF grant was cancelled) or `recovered` (the event was rebuilt after its first write was lost, and the original reason is unknown); ignore a value you don't recognize. On `payment.failed`: the processor's message or code when known (`capture_denied` when PayPal denied a capture it had held, `INSTRUMENT_DECLINED` or `PAYER_ACTION_REQUIRED` when it refused an approved order's capture, `payment_failed` when the processor gave none), which is display text, not a stable code; `recovered` here means the event was rebuilt after its first write was lost, not that the payment was saved. A crypto payment the processor failed (typically too little arrived to process) carries `payment_failed`, and one the processor returned to the donor before it settled carries `refunded_before_settle`; that payment reads `failed`, never `succeeded`.",
    },
  },
};

const REVERSAL_KINDS = [
  "refund",
  "refund_failed",
  "dispute_opened",
  "dispute_won",
  "dispute_lost",
  "nothing_moved",
];

const PARTNER_REVERSAL = {
  type: "object",
  required: [
    "id",
    "payment_id",
    "gift_id",
    "kind",
    "amount",
    "currency",
    "occurred_at",
  ],
  properties: {
    id: { type: "string" },
    payment_id: { type: "string" },
    gift_id: { type: "string" },
    kind: {
      type: "string",
      description: `One of ${REVERSAL_KINDS.map((k) => `\`${k}\``).join(", ")}; \`nothing_moved\` when the reversal takes none of the gift or its fee cover. When it follows a \`dispute_opened\`, the dispute closed without taking the gift: its parts, usually all 0, replace the opening's. Kinds grow within v1: ignore one you don't recognize.`,
    },
    amount: {
      ...PARTNER_AMOUNT,
      description:
        "The parts taken back, in `currency`, out of what earlier refunds and disputes left of the payment. The refund or dispute that reaches the whole payment takes all that is left, so nothing remains of any part. When the refunds and a dispute still open would together pass the whole payment, a new refund's parts are worked out without the dispute's. Events with the same reversal `id` are one refund or dispute: only the one with the highest `seq` counts, so don't add them up. A `dispute_lost` can state less than its `dispute_opened` when a refund came between them or only part of the disputed amount was taken, and more when a refund failed. When a refund fails after a dispute was lost and the dispute now takes more, another `payment.dispute_closed` follows with a higher `seq` and the same reversal `id`, unless the dispute's last close is past the 90 days events are kept. After a `refund_failed` or `dispute_won` the refund or dispute takes nothing, so count 0 for that `id`: the parts stated are given back. They are exactly the ones it took, unless the event that stated those is past the 90 days events are kept. They are then worked out again and can differ.",
    },
    currency: { type: "string" },
    amount_usd: {
      ...PARTNER_AMOUNT,
      description:
        "The same parts in USD cents, at the payment's own rate. When nothing is left of a part in `currency`, nothing is left of it in USD. An older event's `data` can lack it.",
    },
    occurred_at: {
      type: "string",
      format: "date-time",
      description:
        "When the refund was made or failed, or the dispute opened or closed, whichever the event reports. It is when Better Giving recorded it if the processor gave no date, for a failed refund, and for most lost disputes. When another `payment.dispute_closed` says a lost dispute takes more, it keeps the first one's date, so tell which event is newer by `seq`, not by this.",
    },
    reason: {
      type: "string",
      description:
        "Why a dispute closed with `nothing_moved`: `accepted` when the donor was paid by a refund, which has its own event, or `inquiry_closed` when no money was taken. Ignore one you don't recognize.",
    },
    respond_by: { type: "string", format: "date-time" },
  },
};

const PARTNER_PAYOUT_SETTLED = {
  type: "object",
  required: ["payout_id", "amount", "currency", "settled_at", "payment_ids"],
  properties: {
    payout_id: { type: "string" },
    amount: {
      type: "integer",
      minimum: 0,
      description:
        "The grant before the payout provider's `fee`, in integer minor units of `currency`.",
    },
    currency: { type: "string", enum: ["USD"] },
    settled_at: { type: "string", format: "date-time" },
    payment_ids: {
      type: "array",
      items: { type: "string" },
      description:
        "This site's payments among the payout's sources. Informational: they need not sum to `amount`.",
    },
    arrived_amount: {
      type: ["integer", "null"],
      minimum: 1,
      description:
        "What the payout provider sent to the nonprofit's bank, in integer minor units of `arrived_currency` as ISO 4217 counts them: JPY has none, KWD has three decimals, and HUF and IDR have two. A bank in between can take a fee of its own, which isn't known here, so the bank can show less. Null when unknown. An older event's `data` can lack it: read that as null.",
    },
    arrived_currency: {
      type: ["string", "null"],
      pattern: "^[A-Z]{3}$",
      description:
        "The currency of `arrived_amount`, an ISO 4217 code. Null exactly when `arrived_amount` is. An older event's `data` can lack it: read that as null.",
    },
    fee: {
      type: ["integer", "null"],
      minimum: 0,
      description:
        "What the payout provider took out of `amount`, in USD cents whatever `arrived_currency` is. When `arrived_currency` is USD and neither is null, `arrived_amount` and `fee` add up to `amount`. Null when unknown. An older event's `data` can lack it: read that as null.",
    },
  },
};

const PARTNER_PAYOUT_RETURNED = {
  type: "object",
  description: "A payout can come back in parts; each return has its own id.",
  required: ["return_id", "payout_id", "amount", "currency", "returned_at"],
  properties: {
    return_id: { type: "string" },
    payout_id: { type: "string" },
    amount: {
      type: "integer",
      minimum: 0,
      description: "The amount returned, integer minor units.",
    },
    currency: { type: "string", enum: ["USD"] },
    returned_at: { type: "string", format: "date-time" },
  },
};

/** a savings or investments entry (`$/partner/balance-events.ts`) */
const PARTNER_BALANCE_ENTRY = {
  type: "object",
  description:
    "One entry in the nonprofit's Savings (`savings`) or Sustainability Fund (`investments`) balance. An entry is sent once for each status it reaches, so a pending one comes again when it is final or cancelled: keep the newest per `entry_id`. A cancelled entry never moved the balance.",
  required: [
    "entry_id",
    "account",
    "kind",
    "direction",
    "status",
    "amount_minor",
    "balance_before_minor",
    "balance_after_minor",
    "units",
    "units_before",
    "units_after",
    "created_at",
    "updated_at",
  ],
  properties: {
    entry_id: { type: "string" },
    account: { type: "string", enum: ["savings", "investments"] },
    kind: {
      type: "string",
      enum: [
        "donation",
        "interest",
        "dividend",
        "transfer",
        "grant",
        "refund",
        "adjustment",
      ],
      description: `What moved the balance. ${D_MAY_GROW}`,
    },
    direction: { type: "string", enum: ["in", "out"] },
    status: {
      type: "string",
      enum: ["pending", "final", "cancelled"],
      description:
        "A move out of the Sustainability Fund and its withdrawal stay `pending` until Better Giving approves them.",
    },
    amount_minor: {
      type: "integer",
      minimum: 0,
      description:
        "USD cents, never negative: `direction` gives the sign. For `investments`, the value when the entry was written; the units are exact.",
    },
    balance_before_minor: {
      type: ["integer", "null"],
      description: "Savings only: the balance before the entry, in cents.",
    },
    balance_after_minor: {
      type: ["integer", "null"],
      description: "Savings only: the balance after the entry, in cents.",
    },
    units: {
      type: ["string", "null"],
      description:
        "Investments only: the Fund units moved, as exact decimal text.",
    },
    units_before: {
      type: ["string", "null"],
      description: "Investments only: the units held before, as decimal text.",
    },
    units_after: {
      type: ["string", "null"],
      description: "Investments only: the units held after, as decimal text.",
    },
    created_at: { type: "string", format: "date-time" },
    updated_at: { type: "string", format: "date-time" },
  },
};

const PARTNER_BALANCE_MARKED = {
  type: "object",
  description:
    "The Sustainability Fund's daily price, and the nonprofit's units valued at it. Sent for each day it held units, and once more, at 0, for the first day it held none. `mark_id` is the same in the push and in `GET /history`.",
  required: ["mark_id", "date", "units", "price", "value_minor"],
  properties: {
    mark_id: { type: "string" },
    date: { type: "string", format: "date-time" },
    units: { type: "string", description: "Units held, as decimal text." },
    price: {
      type: "string",
      description: "USD per unit, as decimal text.",
    },
    value_minor: {
      type: "integer",
      minimum: 0,
      description: "`units` × `price`, in cents.",
    },
  },
};

const HISTORY_TYPES = [
  "balance.credited",
  "balance.moved",
  "balance.withdrawn",
  "balance.refunded",
  "balance.adjusted",
  "balance.marked",
  "balance.opening",
  "balance.correction",
  "payout.settled",
  "payout.returned",
] as const satisfies readonly HistoryType[];

const PARTNER_HISTORY_ITEM = {
  type: "object",
  required: ["id", "type", "at", "data"],
  properties: {
    id: {
      type: "string",
      description:
        "Stable across reads: `entry:{entry_id}`, `mark:…`, `payout:{payout_id}`, `return:{return_id}`, `opening:savings` or `correction:{entry_id}`.",
    },
    type: {
      type: "string",
      enum: [...HISTORY_TYPES],
      description: `A \`balance.*\` or \`payout.*\` item is shaped like the \`webhooks\` entry of the same name, with the newest status. Two appear only here: \`balance.opening\` (the Savings balance before its first entry, sent only when not 0) and \`balance.correction\` (where a Savings entry's starting balance differs from the previous entry's ending balance). A returned payout whose money was re-sent is listed while both its \`payout.settled\` and \`payout.returned\` events are kept; after that both drop out together, as they net to zero. \`balance.opening\` and \`balance.correction\` have no events and are worked out on each read: when a Savings entry is written or cancelled, one can appear, change under the same \`id\`, or disappear. A read from the start returns the full set, so replace yours with it and drop any it no longer returns. If a Savings entry changes while you page, read from the start again. ${D_MAY_GROW}`,
    },
    at: { type: "string", format: "date-time" },
    data: {
      oneOf: [
        ref("PartnerBalanceEntry"),
        ref("PartnerBalanceMarked"),
        ref("PartnerPayoutSettled"),
        {
          ...PARTNER_PAYOUT_RETURNED,
          description:
            "A `payout.returned` with no recorded event has `returned_at` null and is placed at its payout's time.",
          properties: {
            ...PARTNER_PAYOUT_RETURNED.properties,
            returned_at: { type: ["string", "null"], format: "date-time" },
          },
        },
        {
          type: "object",
          description: "`balance.opening`",
          required: ["account", "balance_minor"],
          properties: {
            account: { type: "string", enum: ["savings"] },
            balance_minor: { type: "integer" },
          },
        },
        {
          type: "object",
          description: "`balance.correction`",
          required: ["account", "amount_minor", "direction", "before_entry_id"],
          properties: {
            account: { type: "string", enum: ["savings"] },
            amount_minor: { type: "integer", minimum: 0 },
            direction: { type: "string", enum: ["in", "out"] },
            before_entry_id: {
              type: "string",
              description:
                "The entry whose starting balance this correction accounts for.",
            },
          },
        },
      ],
    },
  },
};

/** a recurring gift as `GET /recurring/{id}` reads it
 * (`$/partner/recurring.ts`) */
const PARTNER_RECURRING = {
  type: "object",
  required: [
    "id",
    "gift_id",
    "customer_id",
    "state",
    "interval",
    "amount",
    "next_charge_at",
    "latest_payment_id",
    "ended_at",
  ],
  properties: {
    id: { type: "string" },
    gift_id: { type: "string" },
    customer_id: {
      type: "string",
      description:
        "The donor's billing at the processor: a Stripe customer, or for PayPal the subscription the donor approves.",
    },
    state: {
      type: "string",
      enum: ["pending", "active", "lapsed", "ended"],
      description:
        "`pending` until the first collection, then `active`. `lapsed` (its collections failed past the processor's retries) and `ended` (cancelled or deleted) are final. A failing collection leaves the state as it is and sets `failed_attempt`.",
    },
    interval: { type: "string", enum: [...INTERVALS] },
    amount: PARTNER_AMOUNT,
    currency: {
      type: "string",
      description:
        "The currency of `amount`, which every collection is charged in. An older event's `data` can lack it.",
    },
    next_charge_at: { type: ["string", "null"], format: "date-time" },
    latest_payment_id: { type: ["string", "null"] },
    ended_at: { type: ["string", "null"], format: "date-time" },
    failed_attempt: {
      type: "object",
      description:
        "The newest failed collection, while the processor retries it; cleared by the next collection.",
      required: [
        "attempt_key",
        "attempt_count",
        "next_retry_at",
        "failed_at",
        "amount",
        "currency",
      ],
      properties: {
        attempt_key: {
          type: "string",
          description: "The collection retried: the same across its attempts.",
        },
        attempt_count: { type: "integer", minimum: 1 },
        next_retry_at: { type: ["string", "null"], format: "date-time" },
        failed_at: { type: "string", format: "date-time" },
        amount: PARTNER_AMOUNT,
        currency: { type: "string" },
      },
    },
  },
};

const PARTNER_RECURRING_EVENT = {
  ...PARTNER_RECURRING,
  description:
    "The recurring gift as `GET /recurring/{id}` reads it, with why it failed or ended.",
  properties: {
    ...PARTNER_RECURRING.properties,
    reason: {
      type: "string",
      description:
        "On `recurring.ended`: `partner_cancelled`, `donor_cancelled`, `payment_failed` (the gift lapsed) or `processor_ended` (ended at the processor for any other reason); ignore a value you don't recognize. On `recurring.failed`: the processor's decline reason, which is display text, not a stable code.",
    },
  },
};

const PARTNER_RECURRING_CHARGED = {
  type: "object",
  description:
    "A collection succeeded: the recurring gift after it, and the collection as a payment (`recurring_id` set). A recurring collection is never also a `payment.settled`.",
  required: ["recurring", "payment"],
  properties: {
    recurring: ref("PartnerRecurring"),
    payment: ref("PartnerPayment"),
  },
};

/** the fields every event carries beside `type` and `data` */
const ENVELOPE = {
  id: {
    type: "string",
    description: "Stable across retries; the push sends it as `webhook-id`.",
  },
  seq: { type: "integer", minimum: 1 },
  created_at: { type: "string", format: "date-time" },
};

/** the push, as `$/partner/deliver.ts` sends it */
const PUSH_DESCRIPTION =
  "Better Giving POSTs each event as JSON to every enabled webhook endpoint of the nonprofit that takes its type (`/webhook-endpoints`); a new endpoint is enabled only once a signed test of it is answered with a 2xx. With none, events are only in `GET /api/partner/v1/events`. The body is the envelope that pull returns, signed per Standard Webhooks: `webhook-signature` is `v1,` and the base64 HMAC-SHA256 of `{webhook-id}.{webhook-timestamp}.{body}`, keyed with the base64-decoded bytes after the `whsec_` prefix of the endpoint's secret. During the 24 hours after a rotation both secrets sign, and the header carries two space-separated signatures: accept the delivery when either matches. Verify against the raw body before parsing it, and refuse a `webhook-timestamp` more than 5 minutes from your clock; each attempt is signed afresh, so a retry is never stale. Any 2xx answer is delivery, and 204 is the one to send. Anything else fails the attempt: a status outside 2xx, no answer within 10 seconds, a connection error, or a redirect, which is not followed. The address the host resolves to is checked on every attempt, and a private one is refused. Each endpoint has its own attempts: a failed event is tried again no sooner than 30 seconds later, the wait doubling to an hour, until 72 hours after it was queued (the event's `created_at`, or the time a resend, a resume or a passing test queued it again); after that it is only in the pull and the endpoint's log, where it can be sent again. An endpoint is disabled after 14 failed deliveries in a row, counted at most once a minute (events queued together failing together are one outage), until a signed test is answered with a 2xx. One endpoint failing never delays another, and an endpoint that fails is not tried again in the same retry sweep: its other events wait for the next one. Delivery is at least once and not in order: dedupe on `webhook-id`, order by `seq`, and pull from the last `seq` applied to fill a gap. `seq` is the order events were written, not the order things happened: an event whose first write failed is written later and takes a later `seq` than events that followed it (a `payment.settled` after a `payment.refunded`, for example), so a `payment.settled` never undoes a refund or dispute you have already applied. A signed test is a `test.ping` envelope (`seq` 0, empty `data`) that is no event: it is never pulled and is answered like any delivery. Ignore an event type or field you don't recognize.";

const SIGNED_HEADERS = [
  ["webhook-id", "The event's `id`, the same on every attempt."],
  ["webhook-timestamp", "This attempt's Unix time, in seconds."],
  [
    "webhook-signature",
    "`v1,{base64 signature}`, one per secret, space-separated.",
  ],
].map(([name, description]) => ({
  name,
  in: "header",
  required: true,
  description,
  schema: { type: "string" },
}));

const EVENT_PUSHES: Record<EventType, { summary: string; data: Json }> = {
  "payment.settled": {
    summary: "A payment succeeded",
    data: ref("PartnerPaymentEvent"),
  },
  "payment.failed": {
    summary: "A payment failed",
    data: ref("PartnerPaymentEvent"),
  },
  "payment.expired": {
    summary: "A payment was cancelled or expired unpaid",
    data: ref("PartnerPaymentEvent"),
  },
  "payment.updated": {
    summary: "A settled payment's share was distributed or moved",
    data: ref("PartnerPaymentUpdated"),
  },
  "payment.refunded": {
    summary: "A payment was refunded, in whole or in part",
    data: ref("PartnerReversal"),
  },
  "payment.refund_failed": {
    summary: "A refund failed and no longer takes anything from the payment",
    data: ref("PartnerReversal"),
  },
  "payment.disputed": {
    summary: "The donor's bank opened a dispute",
    data: ref("PartnerReversal"),
  },
  "payment.dispute_closed": {
    summary:
      "A dispute closed (won, lost, or with none of the gift taken), or a lost one now takes more",
    data: ref("PartnerReversal"),
  },
  "recurring.charged": {
    summary: "A recurring gift's collection succeeded",
    data: ref("PartnerRecurringCharged"),
  },
  "recurring.failed": {
    summary: "A recurring gift's collection failed",
    data: ref("PartnerRecurringEvent"),
  },
  "recurring.ended": {
    summary: "A recurring gift ended or lapsed",
    data: ref("PartnerRecurringEvent"),
  },
  "payout.settled": {
    summary: "A payout to the nonprofit went out",
    data: ref("PartnerPayoutSettled"),
  },
  "payout.returned": {
    summary: "A payout came back",
    data: ref("PartnerPayoutReturned"),
  },
  "availability.changed": {
    summary: "What the nonprofit can take changed",
    data: ref("PartnerAvailability"),
  },
  "balance.credited": {
    summary: "Savings or the Sustainability Fund took in a gift or earnings",
    data: ref("PartnerBalanceEntry"),
  },
  "balance.moved": {
    summary: "Money moved between the grant balance, Savings and the Fund",
    data: ref("PartnerBalanceEntry"),
  },
  "balance.withdrawn": {
    summary: "Money was withdrawn from Savings or the Fund",
    data: ref("PartnerBalanceEntry"),
  },
  "balance.refunded": {
    summary: "A gift into Savings or the Fund was refunded",
    data: ref("PartnerBalanceEntry"),
  },
  "balance.adjusted": {
    summary: "Better Giving adjusted Savings or the Fund",
    data: ref("PartnerBalanceEntry"),
  },
  "balance.marked": {
    summary: "The Sustainability Fund's daily price",
    data: ref("PartnerBalanceMarked"),
  },
};

/** OpenAPI 3.1 `webhooks`: one entry per event type, all posted to the one
 * receiver */
const partner_webhooks = () =>
  Object.fromEntries(
    EVENT_TYPES.map((type) => [
      type,
      {
        post: {
          operationId: `on_${type.replace(".", "_")}`,
          summary: EVENT_PUSHES[type].summary,
          description: PUSH_DESCRIPTION,
          tags: ["partner"],
          parameters: SIGNED_HEADERS,
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["id", "seq", "type", "created_at", "data"],
                  properties: {
                    ...ENVELOPE,
                    type: { type: "string", const: type },
                    data: EVENT_PUSHES[type].data,
                  },
                },
              },
            },
          },
          responses: {
            204: {
              description:
                "Delivered: any 2xx works and 204 is recommended. The body is ignored.",
            },
            default: {
              description:
                "Not delivered: the event is retried for 72 hours from when it was queued (its `created_at`, or when a resend, a resume or a passing test queued it again).",
            },
          },
        },
      },
    ])
  );

const WEBHOOK_STATUS_TEXT: Record<number, string> = {
  ...PARTNER_STATUS_TEXT,
  410: "The event to resend is past the 90 days kept (`retention_expired`).",
  422: "A nonprofit holds at most 3 webhook endpoints, paused and disabled ones included (`endpoint_limit`, with the `count` held and the `limit`).",
  400: "The request is invalid; `errors` names each field, or `detail` says why when the endpoint's state refuses it. A url that is not https on a public hostname, an unknown event type, pausing or resuming an endpoint that has not passed its test, a resend to an endpoint that is not enabled or for an event type it does not take, a log `result` that is not one of the four, a `limit` outside 1 to 100, and a `cursor` the log did not give are all refused here.",
  409: "A resend while an attempt to send that event is in flight (`delivery_in_flight`): wait for it to finish, then resend. A rotation while an earlier one's overlap holds (`rotation_in_flight`, with `previous_secret_until`): rotate again after that time.",
  404: "Nothing matches this request: no endpoint, delivery or event of this nonprofit has that id, or the endpoint was removed.",
};

const wh_problems = (...statuses: number[]) =>
  partner_problems_as(WEBHOOK_STATUS_TEXT, ...statuses);

const WH_ID = path_param(
  "id",
  { type: "string", format: "uuid" },
  "The endpoint's `id`. Another nonprofit's endpoint is `not_found`."
);

const WH_TYPES = {
  type: "array",
  minItems: 1,
  uniqueItems: true,
  items: { type: "string", enum: [...EVENT_TYPES] },
  description:
    "The event types the endpoint takes. On create, every type when left out; on update, unchanged when left out.",
};

/** `/webhook-endpoints`: a partner's own delivery targets, self-service */
const webhook_endpoint_ops = (): IOperation[] => {
  const one = (description: string) => ({
    ...ok(description, ref("PartnerWebhookEndpoint")),
    headers: NO_STORE,
  });
  return [
    {
      route: "partner-api/routes/webhook-endpoints",
      path: "/api/partner/v1/webhook-endpoints",
      method: "get",
      op: {
        operationId: "list_webhook_endpoints",
        summary: "List the nonprofit's webhook endpoints",
        description:
          "Every endpoint whatever its state, oldest first. Never a secret.",
        security: [{ partnerKey: [] }],
        responses: {
          200: {
            ...ok("The endpoints.", {
              type: "object",
              required: ["endpoints"],
              properties: {
                endpoints: {
                  type: "array",
                  items: ref("PartnerWebhookEndpoint"),
                },
              },
            }),
            headers: NO_STORE,
          },
          ...wh_problems(401, 429, 500),
        },
      },
    },
    {
      route: "partner-api/routes/webhook-endpoints",
      path: "/api/partner/v1/webhook-endpoints",
      method: "post",
      op: {
        operationId: "create_webhook_endpoint",
        summary: "Register a webhook endpoint",
        description:
          "Answers 201 with the endpoint in `awaiting_test` and its `whsec_` secret, shown here and never again. A nonprofit holds at most 3 endpoints, paused and disabled ones included: a fourth is 422 `endpoint_limit`. The endpoint receives nothing until `POST /{id}/test` is answered with a 2xx. The url must be https on the default port and name a public host; the address it resolves to is checked at send time.",
        security: [{ partnerKey: [] }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["url"],
                additionalProperties: false,
                properties: {
                  url: { type: "string", format: "uri", maxLength: 2048 },
                  types: WH_TYPES,
                },
              },
            },
          },
        },
        responses: {
          201: {
            ...ok(
              "The endpoint and its secret.",
              ref("PartnerWebhookEndpointSecret")
            ),
            headers: NO_STORE,
          },
          ...wh_problems(400, 401, 422, 429, 500),
        },
      },
    },
    {
      route: "partner-api/routes/webhook-endpoints.$id",
      path: "/api/partner/v1/webhook-endpoints/{id}",
      method: "get",
      op: {
        operationId: "get_webhook_endpoint",
        summary: "Read a webhook endpoint",
        security: [{ partnerKey: [] }],
        parameters: [WH_ID],
        responses: {
          200: one("The endpoint."),
          ...wh_problems(401, 404, 429, 500),
        },
      },
    },
    {
      route: "partner-api/routes/webhook-endpoints.$id",
      path: "/api/partner/v1/webhook-endpoints/{id}",
      method: "patch",
      op: {
        operationId: "update_webhook_endpoint",
        summary: "Change, pause or resume a webhook endpoint",
        description:
          "Send `url`, `types`, or `paused`; `paused` goes on its own. A changed `url` returns the endpoint to `awaiting_test` (`test_required` is true) whatever its state: nothing is sent to it until its test is answered with a 2xx. Changing `types` alone changes no state, but the pending retries of a type dropped are abandoned (`abandoned` in the log). `paused: true` stops sends and retries at once and applies to an enabled endpoint only. `paused: false` enables a paused endpoint and sends, oldest first, every event of a type it takes that was written after the endpoint was created and is inside the 90 days kept, including ones that gave up earlier; one already delivered is never sent again. Each gets a fresh 72 hours, or until the event's 90 days end, whichever comes first. An endpoint awaiting its test or disabled is refused, 400, until a test passes.",
        security: [{ partnerKey: [] }],
        parameters: [WH_ID],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                additionalProperties: false,
                minProperties: 1,
                properties: {
                  url: { type: "string", format: "uri", maxLength: 2048 },
                  types: WH_TYPES,
                  paused: { type: "boolean" },
                },
              },
            },
          },
        },
        responses: {
          200: one("The endpoint as it now is."),
          ...wh_problems(400, 401, 404, 429, 500),
        },
      },
    },
    {
      route: "partner-api/routes/webhook-endpoints.$id",
      path: "/api/partner/v1/webhook-endpoints/{id}",
      method: "delete",
      op: {
        operationId: "delete_webhook_endpoint",
        summary: "Remove a webhook endpoint",
        description:
          "Removes the endpoint and its delivery log. A repeat is 404 `not_found`.",
        security: [{ partnerKey: [] }],
        parameters: [WH_ID],
        responses: {
          204: { description: "Removed.", headers: NO_STORE },
          ...wh_problems(401, 404, 429, 500),
        },
      },
    },
    {
      route: "partner-api/routes/webhook-endpoints.$id.send-test",
      path: "/api/partner/v1/webhook-endpoints/{id}/test",
      method: "post",
      op: {
        operationId: "test_webhook_endpoint",
        summary: "Send a signed test to one endpoint",
        description:
          "Posts one signed `test.ping` envelope to this endpoint only and answers what came back. A 2xx answer enables an endpoint that was `awaiting_test` or `disabled`, clears its failure count and sends it what it missed. A test is not an event: it is never pulled, and it is recorded in the endpoint's delivery log. Answers 200 whatever the endpoint said: read `delivered` and `reason`.",
        security: [{ partnerKey: [] }],
        parameters: [WH_ID],
        responses: {
          200: {
            ...ok("What the endpoint answered.", ref("PartnerWebhookTest")),
            headers: NO_STORE,
          },
          ...wh_problems(401, 404, 429, 500),
        },
      },
    },
    {
      route: "partner-api/routes/webhook-endpoints.$id.rotate-secret",
      path: "/api/partner/v1/webhook-endpoints/{id}/rotate-secret",
      method: "post",
      op: {
        operationId: "rotate_webhook_endpoint_secret",
        summary: "Rotate an endpoint's secret",
        description:
          "Answers the new secret, shown here once. The old secret keeps signing beside it for 24 hours (`previous_last4`, `previous_secret_until`): every delivery then carries two signatures, so a receiver can switch without a gap." +
          " A rotation while an earlier one's overlap holds is refused, 409 `rotation_in_flight`, with `previous_secret_until` in the answer: deploy the new secret, then rotate again once that time has passed. Only two secrets ever sign, and the one you are deploying is never pushed out. If you lose the new secret, you can replace it only after `previous_secret_until`.",
        security: [{ partnerKey: [] }],
        parameters: [WH_ID],
        responses: {
          200: {
            ...ok(
              "The endpoint and its new secret.",
              ref("PartnerWebhookEndpointSecret")
            ),
            headers: NO_STORE,
          },
          ...wh_problems(401, 404, 409, 429, 500),
        },
      },
    },
    {
      route: "partner-api/routes/webhook-endpoints.$id.deliveries",
      path: "/api/partner/v1/webhook-endpoints/{id}/deliveries",
      method: "get",
      op: {
        operationId: "list_webhook_deliveries",
        summary: "Read an endpoint's delivery log",
        description:
          "Newest event first (a signed test by when it was sent); a retry or a resend does not move a row, so paging by `next_cursor` neither skips nor repeats one. Send `next_cursor` as `cursor` until it is null; an empty `cursor` is a 400. A delivery is kept 90 days from its event's time, however often it is sent again.",
        security: [{ partnerKey: [] }],
        parameters: [
          WH_ID,
          {
            name: "result",
            in: "query",
            required: false,
            schema: {
              type: "string",
              enum: ["delivered", "failed", "retrying", "abandoned"],
            },
          },
          {
            name: "limit",
            in: "query",
            required: false,
            schema: { type: "integer", minimum: 1, maximum: 100, default: 50 },
          },
          {
            name: "cursor",
            in: "query",
            required: false,
            schema: { type: "string" },
          },
        ],
        responses: {
          200: {
            ...ok("A page of the log.", {
              type: "object",
              required: ["deliveries", "next_cursor"],
              properties: {
                deliveries: {
                  type: "array",
                  items: ref("PartnerWebhookDelivery"),
                },
                next_cursor: { type: ["string", "null"] },
              },
            }),
            headers: NO_STORE,
          },
          ...wh_problems(400, 401, 404, 429, 500),
        },
      },
    },
    {
      route:
        "partner-api/routes/webhook-endpoints.$id.deliveries.$event_id.resend",
      path: "/api/partner/v1/webhook-endpoints/{id}/deliveries/{event_id}/resend",
      method: "post",
      op: {
        operationId: "resend_webhook_delivery",
        summary: "Send an event to an endpoint again",
        description:
          "Queues one new attempt, due now, with a fresh 72 hours (or until the event's 90 days end, whichever comes first), and answers 202 with the delivery `retrying`; the attempt goes out on the next retry sweep (within a minute) and is signed afresh, with the same `webhook-id`. An `abandoned` delivery comes back to `retrying`; a `delivered` event is sent again when asked. A signed test (`test_…`) is not an event and cannot be sent again: send a new test. An event past the 90 days kept is 410 `retention_expired`. A delivery whose attempt is in flight is 409 `delivery_in_flight`: wait, then resend. An endpoint that is not enabled (paused, disabled or awaiting its test) is refused, 400: resume it or send a test first. The event type must be one the endpoint takes.",
        security: [{ partnerKey: [] }],
        parameters: [
          WH_ID,
          path_param(
            "event_id",
            { type: "string" },
            "The envelope's `id`, as the log and the pull show it."
          ),
        ],
        responses: {
          202: {
            ...ok("The delivery, queued.", ref("PartnerWebhookDelivery")),
            headers: NO_STORE,
          },
          ...wh_problems(400, 401, 404, 409, 410, 429, 500),
        },
      },
    },
  ];
};

const partner_ops = (): IOperation[] => [
  {
    route: "partner-api/routes/readiness",
    path: "/api/partner/v1/readiness",
    method: "get",
    op: {
      operationId: "get_readiness",
      summary: "Get what the nonprofit's checkout can take",
      security: [{ partnerKey: [] }],
      responses: {
        200: {
          ...ok("The nonprofit's readiness.", ref("PartnerReadiness")),
          headers: NO_STORE,
        },
        ...partner_problems(401, 429, 500),
      },
    },
  },
  {
    route: "partner-api/routes/tokens.$code.estimate",
    path: "/api/partner/v1/tokens/{code}/estimate",
    method: "get",
    op: {
      operationId: "estimate_partner_token",
      summary: "Get the price and minimum gift for a crypto token",
      description:
        "The public `estimate_token` answer, for a site that reaches Better Giving only through this API. An unknown `code` is 404 `not_found`, a coin the crypto processor doesn't take now is 422 `coin_not_accepted`, and a price provider failure is 500 `provider_error`.",
      security: [{ partnerKey: [] }],
      parameters: [
        path_param("code", { type: "string" }, "A readiness `coins[].coin`."),
      ],
      responses: {
        200: {
          ...ok("The minimum gift in tokens and the USD price.", ESTIMATE),
          headers: {
            "Cache-Control": {
              description:
                "The price is the same for every nonprofit: reuse it for up to 30 seconds.",
              schema: { type: "string", enum: ["private, max-age=30"] },
            },
          },
        },
        ...partner_problems_as(
          {
            ...PARTNER_STATUS_TEXT,
            422: "The crypto processor doesn't take this coin now (`coin_not_accepted`).",
          },
          401,
          404,
          422,
          429,
          500
        ),
      },
    },
  },
  {
    route: "partner-api/routes/balance",
    path: "/api/partner/v1/balance",
    method: "get",
    op: {
      operationId: "get_balance",
      summary: "Get the nonprofit's Better Giving balance and next payout",
      description:
        "The figures the nonprofit's dashboard on better.giving shows, in integer minor units of USD. This call only reads: `POST /dashboard/transfers` and `POST /dashboard/withdrawals` move money.",
      security: [{ partnerKey: [] }],
      responses: {
        200: {
          ...ok("The nonprofit's balance.", ref("PartnerBalance")),
          headers: NO_STORE,
        },
        ...partner_problems(401, 429, 500),
      },
    },
  },
  {
    route: "partner-api/routes/members",
    path: "/api/partner/v1/members",
    method: "put",
    op: {
      operationId: "put_members",
      summary: "Replace the people on the nonprofit's team",
      description: `The site's whole list, each person with money: true if they may use the \`/dashboard\` calls and get the nonprofit's donation and banking emails, false if they are only on the team. The highest \`version\` is kept: an older or equal one changes nothing and still answers 200. Emails are lower-cased and de-duplicated. The answer carries no email. A body that is not JSON, an unknown key, a missing or non-integer \`version\`, a malformed email, a missing or non-boolean \`money\` or more than ${MAX_MEMBERS} members is 422 \`unprocessable\`.`,
      security: [{ partnerKey: [] }],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            // MembersBody by hand: wire_schema throws on its to_lower_case
            schema: {
              type: "object",
              required: ["version", "members"],
              properties: {
                version: { type: "integer", minimum: 0, maximum: 2 ** 31 - 1 },
                members: {
                  type: "array",
                  maxItems: MAX_MEMBERS,
                  items: {
                    type: "object",
                    required: ["email", "money"],
                    properties: {
                      email: {
                        type: "string",
                        maxLength: 254,
                        format: "email",
                      },
                      money: { type: "boolean" },
                    },
                    additionalProperties: false,
                  },
                },
              },
              additionalProperties: false,
            },
          },
        },
      },
      responses: {
        200: {
          description: "The list is stored, or a higher version already was.",
          headers: NO_STORE,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["ok"],
                properties: { ok: { type: "boolean", enum: [true] } },
              },
            },
          },
        },
        ...partner_problems(401, 422, 429, 500),
      },
    },
  },
  {
    route: "partner-api/routes/notification-address",
    path: "/api/partner/v1/notification-address",
    method: "put",
    op: {
      operationId: "put_notification_address",
      summary: "Update the hosted site's reply-to notification address",
      description:
        "Relays the hosted site's current operator notification address to the mail registry (`null` clears it). `version` is a positive integer that rises by one on every saved change, paired with `Idempotency-Key: notification-address-<version>`. Returns an empty `200` only after durable storage, a safe replay of the same version and address, or ignoring an older version. No email address is returned in responses or errors.",
      security: [{ partnerKey: [] }],
      parameters: [
        {
          name: "Idempotency-Key",
          in: "header",
          required: true,
          description:
            "Must equal `notification-address-<version>` for the submitted `version`.",
          schema: { type: "string", minLength: 1, maxLength: 255 },
        },
      ],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              type: "object",
              required: ["version", "email"],
              properties: {
                version: {
                  type: "integer",
                  minimum: 1,
                  maximum: Number.MAX_SAFE_INTEGER,
                },
                email: {
                  type: ["string", "null"],
                  maxLength: 254,
                  format: "email",
                },
              },
              additionalProperties: false,
            },
          },
        },
      },
      responses: {
        200: {
          description:
            "The notification address update was durably applied or an older version was safely ignored.",
          headers: NO_STORE,
        },
        ...partner_problems_as(
          {
            ...PARTNER_STATUS_TEXT,
            400: "The `Idempotency-Key` header is missing.",
            409: "The `Idempotency-Key` does not match `version`, or the version was already used with a different address (`idempotency_conflict`).",
            422: "The body is not JSON, carries an unknown field, or has an invalid `version` or `email` (`unprocessable`).",
            502: "The mail registry returned an unexpected response.",
            503: "The mail registry is unavailable; retry with the same key.",
            504: "The mail registry timed out; retry with the same key.",
          },
          400,
          401,
          409,
          422,
          429,
          500,
          502,
          503,
          504
        ),
      },
    },
  },
  {
    route: "partner-api/routes/receipt-message",
    path: "/api/partner/v1/receipt-message",
    method: "get",
    op: {
      operationId: "get_receipt_message",
      summary: "Get the message donors get on the nonprofit's receipts",
      description:
        "The message Better Giving prints on the receipt of each gift to the nonprofit, whether it was saved here or on better.giving. No event tells the site when it changes on better.giving: read it each time someone opens it to edit. Only the nonprofit's own hosted site may call this.",
      security: [{ partnerKey: [] }],
      responses: {
        200: {
          ...ok("The message now on receipts.", RECEIPT_MESSAGE),
          headers: NO_STORE,
        },
        ...site_problems(401, 429, 500),
      },
    },
  },
  {
    route: "partner-api/routes/receipt-message",
    path: "/api/partner/v1/receipt-message",
    method: "put",
    op: {
      operationId: "put_receipt_message",
      summary: "Set the message donors get on the nonprofit's receipts",
      description: `Replaces the message; receipts sent from then on carry it. Each \`\\r\\n\` or \`\\r\` becomes \`\\n\`, then both ends are trimmed. What is left may be at most ${MAX_RECEIPT_MSG_CHAR} characters, counted in UTF-16 code units as JavaScript's \`length\` does. An empty message or \`null\` clears it. Sending the same message again is safe, and the last save wins. Only the nonprofit's own hosted site may call this.`,
      security: [{ partnerKey: [] }],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              type: "object",
              required: ["message"],
              properties: { message: { type: ["string", "null"] } },
            },
          },
        },
      },
      responses: {
        200: {
          ...ok("The message as saved.", RECEIPT_MESSAGE),
          headers: NO_STORE,
        },
        ...partner_problems_as(
          {
            ...SITE_STATUS_TEXT,
            422: "`message` is missing, neither text nor `null`, or too long (`unprocessable`, with `message` in `errors`).",
          },
          401,
          422,
          429,
          500
        ),
      },
    },
  },
  {
    route: "partner-api/routes/payments",
    path: "/api/partner/v1/payments",
    method: "post",
    op: {
      operationId: "create_payment",
      summary: "Create a payment for the nonprofit's hosted site",
      description:
        "Makes one payment on Better Giving's own processor accounts, payable only by `method`, or records a pledge (`stock`, `ira_qcd` and `check`, below). The four `amount` parts are integer minor units of `currency` (`decimals` in readiness `currency_options` says how many decimals that is) and are charged as sent, never repriced. A `method` that doesn't take the `currency` is 422 `unsupported`. `gift_id` is the site's own id for the gift and is unique per nonprofit: the same request again answers the same payment and makes no second one, and the same `gift_id` with a different amount, currency, method, donor email, authorization or `contribution_offered` is a 409 `idempotency_conflict`. Only a PayPal or Venmo payment the donor can no longer pay is replaced: one that reads `failed` or `cancelled` (`payment.failed` or `payment.expired`), or one over an hour old whose order PayPal has voided or no longer has. The same request then answers a new payment with a new order, and repeats after that answer the new payment, until it can't be paid either. A payment by any other method is not replaced, even once it reads `failed` or `cancelled`: the same request still answers it. To let the donor try again, send a new `gift_id`, with a new `Idempotency-Key` if you send one. A refused request leaves the `gift_id` free to retry with a corrected body, unless it repeats a PayPal or Venmo payment already made: then send the corrected body under a new `gift_id`, with a new `Idempotency-Key` if you send one. A request still being made, or one the DAF provider is still processing, answers 503 with `Retry-After`: send the same request again. A DAF payment takes `authorized_session_id`, used once: it is part of what the `gift_id` must repeat. A second gift on an authorization whose payment is recorded is refused; on one whose payment is not recorded yet it answers 503 until that claim is two minutes old, then takes it over. `donor.address` fields are trimmed before length checks; blank fields are omitted, and the address is stored only when `street` or `city` is non-empty, then printed on the donor's receipt (donation summary on DAF) and on recurring renewals. It is not part of what the `gift_id` must repeat, and a repeat keeps the address already stored, unless it answers a new PayPal order: send the same one on every retry. On PayPal, a stored address is kept over PayPal's. A `tribute` with `notify` sends the honoree notice with the receipt, as at checkout; optional `notify.message` is trimmed before its 250-character length check, blank values are omitted, and when non-empty it is included in that notice as plain text with line breaks kept. `crypto` takes `coin`, one of readiness `coins` (else 422 `coin_not_accepted`), and is part of what the `gift_id` must repeat; under the coin's minimum it is 422 `below_minimum`, and it answers a `deposit`. `stock`, `ira_qcd` and `check` are pledges: the donor sends the gift through their own broker or IRA custodian, or mails a check, and the answer's `transfer` tells them where. A stock pledge is in shares, named in `stock` (`shares` includes any `contribution_shares`), with all four `amount` parts 0; an IRA pledge is in `amount`, with an optional `custodian`; a check is in `amount`; none has a fee to cover. The ticker, the shares and the custodian are part of what the `gift_id` must repeat. `reference` is what the donor quotes to their broker or custodian or, on a check, writes in its memo with the nonprofit's name (`transfer.memo`). Without one, `reference` is the campaign's or nonprofit's name. A pledge stays `pending` until Better Giving records that it arrived, then settles with `payment.settled`, whose `amount` is what was received, split as the donor pledged it. `token` is what the method's browser half confirms with: a Stripe client secret, a PayPal order id, or for every other method the payment id. Better Giving captures a PayPal or Venmo order itself once the donor approves it (unless the payment was already closed): the site never captures it. `gift_url` is the donor's private page for the gift, `https://<the site's address>/gift/<token>`: the gift's receipt links to it, and a signed-in donor who opens the gift on better.giving is sent there. It must be on the nonprofit's own hosted site, else 400 `invalid_request`. It is not part of what the `gift_id` must repeat, and a repeat keeps the link already stored, unless it answers a new PayPal order: send the same one on every retry. No answer or event repeats it. Without it, the gift's receipt links to the gift's page on better.giving.",
      security: [{ partnerKey: [] }],
      parameters: [partner_idempotency_key],
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: wire_schema(payment_request) },
        },
      },
      responses: {
        200: {
          ...ok("The payment, new or replayed.", {
            type: "object",
            required: ["id", "amount_usd", "usd_per_unit", "client"],
            properties: {
              id: { type: "string" },
              ...ASKED_IN_USD,
              client: {
                type: "object",
                required: ["provider", "token"],
                properties: {
                  provider: {
                    type: "string",
                    enum: ["stripe", "paypal", "chariot", "crypto", "pledge"],
                  },
                  token: { type: "string" },
                },
              },
              deposit: {
                type: "object",
                description:
                  "A crypto payment's deposit: where the donor sends `coin_amount` of `coin` on `network`, with `memo` when it is not null. `gift_coin_amount` is the gift and its fee cover's share. The deposit is watched until `valid_until`; a payment nothing arrived on by then is cancelled and told as `payment.expired`. A deposit that still arrives after that settles the payment, and the site then receives `payment.settled` for it.",
                required: [
                  "address",
                  "memo",
                  "coin",
                  "network",
                  "network_name",
                  "coin_amount",
                  "valid_until",
                ],
                properties: {
                  address: { type: "string" },
                  memo: { type: ["string", "null"] },
                  coin: { type: "string" },
                  network: { type: "string" },
                  network_name: NETWORK_NAME,
                  coin_amount: { type: "string" },
                  gift_coin_amount: { type: "string" },
                  valid_until: { type: "string", format: "date-time" },
                },
              },
              transfer: PARTNER_TRANSFER,
            },
          }),
          headers: NO_STORE,
        },
        ...partner_problems_as(
          PAYMENT_STATUS_TEXT,
          400,
          401,
          409,
          410,
          422,
          429,
          500,
          502,
          503
        ),
      },
    },
  },
  {
    route: "partner-api/routes/payments.$id",
    path: "/api/partner/v1/payments/{id}",
    method: "get",
    op: {
      operationId: "get_payment",
      summary: "Get a payment as Better Giving holds it",
      description:
        "A read of Better Giving's own record: it never contacts a processor and never captures. Another nonprofit's payment is `not_found`.",
      security: [{ partnerKey: [] }],
      parameters: [
        path_param(
          "id",
          { type: "string" },
          "The id `POST /payments` answered."
        ),
      ],
      responses: {
        200: {
          ...ok("The payment.", ref("PartnerPayment")),
          headers: NO_STORE,
        },
        ...partner_problems(401, 404, 429, 500),
      },
    },
  },
  {
    route: "partner-api/routes/payments.$id.told",
    path: "/api/partner/v1/payments/{id}/told",
    method: "post",
    op: {
      operationId: "tell_payment",
      summary: "Report that the donor sent a pledge or asked for it to be sent",
      description:
        "For a `stock`, `ira_qcd` or `check` payment, once the donor says they mailed the check, or asked their broker or custodian to send the gift: Better Giving's staff are mailed to expect it. A repeat answers the first `told_at` and mails nobody. A payment by any other method is `not_found`.",
      security: [{ partnerKey: [] }],
      parameters: [
        path_param(
          "id",
          { type: "string" },
          "The id `POST /payments` answered."
        ),
      ],
      responses: {
        200: {
          ...ok("When the donor first said so.", {
            type: "object",
            required: ["id", "told_at"],
            properties: {
              id: { type: "string" },
              told_at: { type: "string", format: "date-time" },
            },
          }),
          headers: NO_STORE,
        },
        ...partner_problems(401, 404, 429, 500),
      },
    },
  },
  {
    route: "partner-api/routes/paypal-approvals.$token",
    path: "/api/partner/v1/paypal-approvals/{token}",
    method: "get",
    op: {
      operationId: "get_paypal_approval",
      summary: "Ask whether the donor approved a PayPal or Venmo gift",
      description:
        "For when PayPal's window closes without saying whether the donor approved an order or PayPal started a subscription: it asks PayPal about the order or subscription, and never captures. `unapproved` is PayPal's own word that an order hasn't been approved or is void (`CREATED`, `PAYER_ACTION_REQUIRED`, `VOIDED`), or that PayPal hasn't started a subscription yet (`APPROVAL_PENDING`, `APPROVED`), so the form can be offered again. A subscription can still read `APPROVED` for a moment while PayPal finishes starting it, so re-read before offering a second gift. `declined` is an order, whatever state PayPal gives it, that the donor approved but PayPal then refused to collect because of how they were paying, or held the payment and later denied it, so nothing was taken: `GET /payments/{id}` reads `failed`, and the form can be offered again, because repeating the `POST /payments` request with the same `gift_id` answers a new payment with a new order. Better Giving never tries to collect a declined order again, even if the donor approves it once more. If PayPal has collected it after all, or holds a payment on it, the order answers `approved`, and `GET /payments/{id}` reads `failed` until `payment.settled`. `approved` is every other state PayPal names, or a gift whose money Better Giving has already recorded, which it answers without asking PayPal. `GET /payments/{id}` can't tell `unapproved` from `approved`: it reads `pending` before the approval and just after it. `approved` doesn't say the money was taken: `payment.settled` does, or `recurring.charged` on a recurring gift. A token that isn't from one of this nonprofit's own PayPal or Venmo gifts is `not_found`.",
      security: [{ partnerKey: [] }],
      parameters: [
        path_param(
          "token",
          { type: "string" },
          "The `client.token` that `POST /payments` or `POST /recurring` answered."
        ),
      ],
      responses: {
        200: {
          ...ok("The approval state of the order or subscription.", {
            type: "object",
            required: ["state"],
            properties: {
              state: {
                type: "string",
                enum: ["unapproved", "approved", "declined"],
              },
            },
          }),
          headers: NO_STORE,
        },
        ...partner_problems_as(
          {
            ...PARTNER_STATUS_TEXT,
            503: "PayPal didn't answer, refused Better Giving's request, or no longer has the order or subscription (`provider_error`). In each case the donor may have approved. Retry the same request after `Retry-After` seconds. If the 503 lasts on a one-time order, PayPal may no longer have it: repeat `POST /payments` with the same `gift_id`. If that gift's current payment failed or expired, or is over an hour old and PayPal no longer has its order, it answers a new order. On a subscription there is no such repeat: keep retrying this request.",
          },
          401,
          404,
          429,
          500,
          503
        ),
      },
    },
  },
  {
    route: "partner-api/routes/recurring",
    path: "/api/partner/v1/recurring",
    method: "post",
    op: {
      operationId: "create_recurring",
      summary: "Create a recurring gift for the nonprofit's hosted site",
      description:
        "`POST /payments`' body plus `interval` and `donor_page_url`, with its rules: the four parts are charged as sent on every collection (PayPal can add a failed collection's amount to the next one), `gift_id` is unique per nonprofit and kept for good (the same request again answers the same gift and makes no second subscription; the same `gift_id` with a difference `POST /payments` refuses, with another `interval` or `donor_page_url`, or already used for a one-time payment, is a 409 `idempotency_conflict`), and the request is limited per `donor_ip`. The `amount` of each payment after the gift's first says what was charged. The first payment always shows the parts as sent. The method must offer the interval in readiness `intervals`, else 422 `unsupported`. `token` is what the method's browser half confirms with: a Stripe SetupIntent's client secret, or the PayPal subscription id the donor approves. The gift is `pending` until its first collection, which is told as `recurring.charged`, never `payment.settled`. With a `gift_url`, the gift's receipt for the first collection links to it as sent, and the one for each later collection links to `<gift_url>?payment=<payment id>`, the `payment.id` its `recurring.charged` names.",
      security: [{ partnerKey: [] }],
      parameters: [partner_idempotency_key],
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: wire_schema(recurring_request) },
        },
      },
      responses: {
        200: {
          ...ok("The recurring gift, new or replayed.", {
            type: "object",
            required: [
              "id",
              "amount_usd",
              "usd_per_unit",
              "customer_id",
              "state",
              "started_at",
              "client",
            ],
            properties: {
              id: { type: "string" },
              ...ASKED_IN_USD,
              customer_id: { type: "string" },
              state: { type: "string", enum: ["pending"] },
              started_at: { type: "string", format: "date-time" },
              client: {
                type: "object",
                required: ["provider", "token"],
                properties: {
                  provider: { type: "string", enum: ["stripe", "paypal"] },
                  token: { type: "string" },
                },
              },
            },
          }),
          headers: NO_STORE,
        },
        ...partner_problems(400, 401, 409, 422, 429, 500, 502, 503),
      },
    },
  },
  {
    route: "partner-api/routes/recurring.$id",
    path: "/api/partner/v1/recurring/{id}",
    method: "get",
    op: {
      operationId: "get_recurring",
      summary: "Get a recurring gift as Better Giving holds it",
      description:
        "A read of Better Giving's own record. Another nonprofit's recurring gift is `not_found`.",
      security: [{ partnerKey: [] }],
      parameters: [
        path_param(
          "id",
          { type: "string" },
          "The id `POST /recurring` answered."
        ),
      ],
      responses: {
        200: {
          ...ok("The recurring gift.", ref("PartnerRecurring")),
          headers: NO_STORE,
        },
        ...partner_problems(401, 404, 429, 500),
      },
    },
  },
  {
    route: "partner-api/routes/recurring.$id.cancel",
    path: "/api/partner/v1/recurring/{id}/cancel",
    method: "post",
    op: {
      operationId: "cancel_recurring",
      summary: "End a recurring gift at once",
      description:
        "Stops every later collection and answers when the gift ended; `recurring.ended` follows. Safe to repeat: a repeat answers the same `ended_at`. Once the gift has ended, the answer waits for one attempt to stop billing at the processor, and a repeat makes another until the processor has confirmed the stop. An attempt that fails never fails the cancel: the stop is retried until the processor confirms it. Another nonprofit's recurring gift is `not_found`.",
      security: [{ partnerKey: [] }],
      parameters: [
        path_param(
          "id",
          { type: "string" },
          "The id `POST /recurring` answered."
        ),
      ],
      responses: {
        200: {
          ...ok("When the gift ended.", {
            type: "object",
            required: ["id", "ended_at"],
            properties: {
              id: { type: "string" },
              ended_at: { type: "string", format: "date-time" },
            },
          }),
          headers: NO_STORE,
        },
        ...partner_problems(401, 404, 429, 500),
      },
    },
  },
  {
    route: "partner-api/routes/wallet-hosts",
    path: "/api/partner/v1/wallet-hosts",
    method: "get",
    op: {
      operationId: "list_wallet_hosts",
      summary: "List the hosts the nonprofit's forms are embedded on",
      security: [{ partnerKey: [] }],
      responses: {
        200: {
          ...ok("The nonprofit's own hosts.", ref("PartnerWalletHosts")),
          headers: NO_STORE,
        },
        ...partner_problems(401, 429, 500),
      },
    },
  },
  {
    route: "partner-api/routes/wallet-hosts",
    path: "/api/partner/v1/wallet-hosts",
    method: "put",
    op: {
      operationId: "put_wallet_hosts",
      summary: "Replace the hosts the nonprofit's forms are embedded on",
      description: `Replaces the whole list and answers the rows. Each host is lower-cased and its scheme, port and path dropped; an IP address, \`localhost\` or a name that isn't a public domain is 400 \`invalid_request\` naming its index. The site's own address on Better Giving and any site host Better Giving set for the nonprofit are always kept. A host left out is no longer the nonprofit's. At most ${MAX_WALLET_HOSTS_PER_NPO} hosts after duplicates collapse, the kept ones included, from at most ${MAX_WALLET_HOSTS_LISTED} entries. Before it answers it updates the wallets for each host it adds or drops; if a Stripe call fails or is rate limited it answers 502 \`provider_error\` with the list saved. A host not registered yet reads \`registering\` until a later \`PUT\` of the same list or Better Giving's scheduled job registers it. Payments never depend on a host's status.`,
      security: [{ partnerKey: [] }],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              type: "object",
              required: ["hosts"],
              properties: {
                hosts: {
                  type: "array",
                  maxItems: MAX_WALLET_HOSTS_LISTED,
                  items: { type: "string" },
                },
              },
            },
          },
        },
      },
      responses: {
        200: {
          ...ok("The nonprofit's hosts.", ref("PartnerWalletHosts")),
          headers: NO_STORE,
        },
        ...partner_problems_as(
          {
            ...PARTNER_STATUS_TEXT,
            502: "Updating the hosts' wallets with the payment provider failed. The list is saved; send the same list again later.",
          },
          400,
          401,
          429,
          500,
          502
        ),
      },
    },
  },
  {
    route: "partner-api/routes/assistant-connections",
    path: "/api/partner/v1/assistant-connections",
    method: "get",
    op: {
      operationId: "list_assistant_connections",
      summary: "List the nonprofit's AI assistant connections",
      description:
        "The connections to AI assistants, such as Claude or ChatGPT, that people of the nonprofit allowed on better.giving, newest first. One that has ended is not listed. One that goes unused for 90 days ends by itself. When the person who allowed one loses access to the nonprofit, it can stay listed, but its assistant's next request is refused and ends it. Only the nonprofit's own hosted site may call this.",
      security: [{ partnerKey: [] }],
      responses: {
        200: {
          ...ok(
            "The nonprofit's connections.",
            ref("PartnerAssistantConnections")
          ),
          headers: NO_STORE,
        },
        ...site_problems(401, 429, 500),
      },
    },
  },
  {
    route: "partner-api/routes/assistant-connections.$id",
    path: "/api/partner/v1/assistant-connections/{id}",
    method: "delete",
    op: {
      operationId: "end_assistant_connection",
      summary: "End an AI assistant's connection to the nonprofit",
      description:
        "Ends one connection for good: its assistant's next request is refused, and a person has to allow a new connection on better.giving to replace it. An `id` that is unknown, already ended or another nonprofit's is 404 `not_found`. Only the nonprofit's own hosted site may call this.",
      security: [{ partnerKey: [] }],
      parameters: [
        path_param(
          "id",
          { type: "string", format: "uuid" },
          "The connection's `id`, as the list gives it."
        ),
      ],
      responses: {
        204: { description: "Ended.", headers: NO_STORE },
        ...site_problems(401, 404, 429, 500),
      },
    },
  },
  {
    route: "partner-api/routes/events",
    path: "/api/partner/v1/events",
    method: "get",
    op: {
      operationId: "list_events",
      summary: "Pull the nonprofit's events after a cursor",
      description:
        "The same events Better Giving posts to the nonprofit's webhook endpoints (`/webhook-endpoints`; this document's `webhooks`, one per event type, with each type's `data`), for the ones a push missed. `seq` rises per nonprofit in commit order, so a reader that has seen `n` never finds a new event at or below it. Send `next_cursor` as the next `after`. `seq` is the order events were written, not the order things happened, so a late `payment.settled` never undoes a refund or dispute you have already applied. Events are kept 90 days; an `after` older than that, or past the newest event, answers 410 `cursor_expired`, whose `detail` names the newest `seq`. Unknown event types and fields are ignored.",
      security: [{ partnerKey: [] }],
      parameters: [
        {
          name: "after",
          in: "query",
          required: false,
          description: "The last `seq` already applied. Default 0.",
          schema: { type: "integer", minimum: 0 },
        },
        {
          name: "limit",
          in: "query",
          required: false,
          description: "Events to return, 1 to 100. Default 100.",
          schema: { type: "integer", minimum: 1, maximum: 100 },
        },
      ],
      responses: {
        200: {
          ...ok("Events in order, and the cursor to continue from.", {
            type: "object",
            required: ["events", "next_cursor"],
            properties: {
              events: {
                type: "array",
                items: {
                  type: "object",
                  required: ["id", "seq", "type", "created_at", "data"],
                  properties: {
                    ...ENVELOPE,
                    type: {
                      type: "string",
                      description: `One of ${EVENT_TYPES.map((t) => `\`${t}\``).join(", ")}. Types grow within v1: ignore one you don't recognize.`,
                    },
                    data: {
                      type: "object",
                      additionalProperties: true,
                      description:
                        "Shaped by `type`: the `webhooks` entry of the same name.",
                    },
                  },
                },
              },
              next_cursor: { type: "integer", minimum: 0 },
            },
          }),
          headers: NO_STORE,
        },
        ...partner_problems(400, 401, 410, 429, 500),
      },
    },
  },
  {
    route: "partner-api/routes/history",
    path: "/api/partner/v1/history",
    method: "get",
    op: {
      operationId: "list_history",
      summary: "Read the nonprofit's whole balance history",
      description:
        "Every Savings and Sustainability Fund entry, daily Fund price, payout and returned payout, oldest first, to import from the start or to catch up after a site upgrade: events the site skipped before it knew their type are not pulled again, so read this to fill them in. Items are keyed by `id`; upsert each by `id`, so reading again from the start or an earlier cursor is safe. An item written while you page can be dated behind your cursor: this read skips it, and its event tells you of it (opening and correction items have no events, so take them from a read from the start). Send `next_cursor` as the next `cursor` until it is null.",
      security: [{ partnerKey: [] }],
      parameters: [
        {
          name: "cursor",
          in: "query",
          required: false,
          description:
            "The `next_cursor` from the previous page. Omit it to read from the start.",
          schema: { type: "string" },
        },
        {
          name: "limit",
          in: "query",
          required: false,
          description: "Items to return, 1 to 100. Default 100.",
          schema: { type: "integer", minimum: 1, maximum: 100 },
        },
      ],
      responses: {
        200: {
          ...ok("Items in order, and the cursor to continue from.", {
            type: "object",
            required: ["items", "next_cursor"],
            properties: {
              items: { type: "array", items: ref("PartnerHistoryItem") },
              next_cursor: {
                type: ["string", "null"],
                description: "Null on the last page.",
              },
            },
          }),
          headers: NO_STORE,
        },
        ...partner_problems(400, 401, 429, 500),
      },
    },
  },
  ...webhook_endpoint_ops(),
  {
    route: "partner-api/routes/reversals.$id",
    path: "/api/partner/v1/reversals/{id}",
    method: "get",
    op: {
      operationId: "get_reversal",
      summary: "Get a refund or dispute as Better Giving holds it",
      description:
        "The reversal's newest state. A dispute keeps one id from its opening on. Its close can state other parts than its opening did, and a later close can replace an earlier one, as when a lost dispute takes more because a refund failed. A PayPal chargeback reported before its dispute opens is sent under an id of its own, which isn't updated when the dispute's own events then state the same money. Another nonprofit's reversal is `not_found`, and so is one whose last event is past the 90 days events are kept.",
      security: [{ partnerKey: [] }],
      parameters: [
        path_param(
          "id",
          { type: "string" },
          "The reversal `id` an event carried."
        ),
      ],
      responses: {
        200: {
          ...ok("The reversal.", ref("PartnerReversal")),
          headers: NO_STORE,
        },
        ...partner_problems(401, 404, 429, 500),
      },
    },
  },
  ...dashboard_ops(),
];

/** the money-only dashboard: the hosted site's own key plus a
 * `Better-Giving-Member` email the site's member list grants money access */
function dashboard_ops(): IOperation[] {
  const get = (
    route: string,
    path: string,
    operationId: string,
    summary: string,
    schema: string,
    paged = false,
    extra: Json[] = []
  ): IOperation => ({
    route,
    path,
    method: "get",
    op: {
      operationId,
      summary,
      security: [{ partnerKey: [] }],
      parameters: [
        ...(paged ? DASH_PAGE_PARAMS : [MEMBER_HEADER_PARAM]),
        ...extra,
      ],
      responses: {
        200: {
          ...ok(
            summary.replace(/^Get /, "").replace(/^./, (c) => c.toUpperCase()) +
              ". Money is in integer USD minor units unless a field says otherwise.",
            ref(schema)
          ),
          headers: NO_STORE,
        },
        ...partner_problems(400, 401, 403, 404, 429, 500),
      },
    },
  });
  return [
    get(
      "partner-api/routes/dashboard",
      "/api/partner/v1/dashboard",
      "get_dashboard",
      "Get the nonprofit's money dashboard overview",
      "PartnerDashboard"
    ),
    get(
      "partner-api/routes/dashboard.payouts",
      "/api/partner/v1/dashboard/payouts",
      "get_dashboard_payouts",
      "Get the nonprofit's payouts",
      "PartnerDashboardPayouts",
      true
    ),
    get(
      "partner-api/routes/dashboard.grants",
      "/api/partner/v1/dashboard/grants",
      "get_dashboard_grants",
      "Get the nonprofit's grants",
      "PartnerDashboardGrants",
      true
    ),
    get(
      "partner-api/routes/dashboard.savings",
      "/api/partner/v1/dashboard/savings",
      "get_dashboard_savings",
      "Get the nonprofit's savings",
      "PartnerDashboardSavings",
      true
    ),
    get(
      "partner-api/routes/dashboard.investments",
      "/api/partner/v1/dashboard/investments",
      "get_dashboard_investments",
      "Get the nonprofit's investments",
      "PartnerDashboardInvestments",
      true
    ),
    get(
      "partner-api/routes/dashboard.banking",
      "/api/partner/v1/dashboard/banking",
      "get_dashboard_banking",
      "Get the nonprofit's banking",
      "PartnerDashboardBanking"
    ),
    get(
      "partner-api/routes/dashboard.banking.$bank_id",
      "/api/partner/v1/dashboard/banking/{bank_id}",
      "get_dashboard_bank_method",
      "Get one of the nonprofit's filed bank accounts",
      "PartnerDashboardBankMethod",
      false,
      [
        path_param(
          "bank_id",
          { type: "string" },
          "The filed bank account's id."
        ),
      ]
    ),
    ...dash_banking_ops(),
    get(
      "partner-api/routes/dashboard.referrals",
      "/api/partner/v1/dashboard/referrals",
      "get_dashboard_referrals",
      "Get the nonprofit's referrals",
      "PartnerDashboardReferrals"
    ),
    get(
      "partner-api/routes/dashboard.referrals.earnings",
      "/api/partner/v1/dashboard/referrals/earnings",
      "get_dashboard_referral_earnings",
      "Get the nonprofit's referral earnings",
      "PartnerDashboardEarnings",
      true
    ),
    get(
      "partner-api/routes/dashboard.referrals.payouts",
      "/api/partner/v1/dashboard/referrals/payouts",
      "get_dashboard_referral_payouts",
      "Get the nonprofit's referral payouts",
      "PartnerDashboardRefPayouts",
      true
    ),
    {
      route: "partner-api/routes/dashboard.payout-minimum",
      path: "/api/partner/v1/dashboard/payout-minimum",
      method: "put",
      op: {
        operationId: "put_dashboard_payout_minimum",
        summary: "Set the nonprofit's payout minimum",
        description:
          "The grant amount the balance must reach before a grants run pays it out, as the dashboard's payout threshold sets it. It may not fall below Better Giving's minimum: under it is 422 `below_minimum`, carrying that minimum as `minimum_minor`. A body that is not JSON, an unknown key or a missing or non-integer `minimum_minor` is 400 `invalid_request`. The same value again changes nothing and answers the same 200.",
        security: [{ partnerKey: [] }],
        parameters: [MEMBER_HEADER_PARAM],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["minimum_minor"],
                properties: {
                  minimum_minor: {
                    type: "integer",
                    description: "The new minimum, in USD minor units.",
                  },
                },
                additionalProperties: false,
              },
            },
          },
        },
        responses: {
          200: {
            ...ok(
              "The payout minimum now in effect. Money is in integer USD minor units unless a field says otherwise.",
              ref("PartnerDashboardPayoutMinimum")
            ),
            headers: NO_STORE,
          },
          ...partner_problems_as(
            {
              ...PARTNER_STATUS_TEXT,
              422: "The minimum is under Better Giving's: `below_minimum`, carrying it as `minimum_minor`.",
            },
            400,
            401,
            403,
            404,
            422,
            429,
            500
          ),
        },
      },
    },
    {
      route: "partner-api/routes/dashboard.allocation",
      path: "/api/partner/v1/dashboard/allocation",
      method: "put",
      op: {
        operationId: "put_dashboard_allocation",
        summary: "Set how the nonprofit's gifts are split",
        description:
          "How each gift's net is split across grants, savings and investments from now on, as the allocation on the dashboard's donations page sets it; gifts already settled stay where they landed. That page's rules apply: each percent from 0 to 100, and the three summing to 100. A split they refuse is 422 `unprocessable`, its `detail` the page's own message and, when percents are out of range, `errors` naming each such field. A body that is not JSON, an unknown key or a missing or non-integer percent is 400 `invalid_request`. The same split again changes nothing and answers the same 200.",
        security: [{ partnerKey: [] }],
        parameters: [MEMBER_HEADER_PARAM],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["grants_pct", "savings_pct", "investments_pct"],
                properties: {
                  grants_pct: {
                    ...D_PCT,
                    description: "The part held as grants, waiting for payout.",
                  },
                  savings_pct: {
                    ...D_PCT,
                    description: "The part kept in savings.",
                  },
                  investments_pct: {
                    ...D_PCT,
                    description: "The part invested.",
                  },
                },
                additionalProperties: false,
              },
            },
          },
        },
        responses: {
          200: {
            ...ok(
              "The split now in effect.",
              ref("PartnerDashboardAllocation")
            ),
            headers: NO_STORE,
          },
          ...partner_problems_as(
            {
              ...PARTNER_STATUS_TEXT,
              422: "The donations page's rules refuse the split: `unprocessable`, its `detail` saying why.",
            },
            400,
            401,
            403,
            404,
            422,
            429,
            500
          ),
        },
      },
    },
    {
      route: "partner-api/routes/dashboard.transfers",
      path: "/api/partner/v1/dashboard/transfers",
      method: "post",
      op: {
        operationId: "create_dashboard_transfer",
        summary: "Move money between savings and investments",
        description:
          "Moves `amount_minor` out of the account `from` names into the other, by the dashboard transfer's rules. Out of investments the move is `pending` until it is approved, and savings is credited then. `Idempotency-Key` is required: the same key and body for 24 hours replays the first answer as a 200 with no second move, the same key with another body is 409 `idempotency_conflict`, and a retry while the first is still running is that 409 with `Retry-After`. A refusal the rules make, such as more than the balance holds, is 422 `unprocessable` whose `detail` is the dashboard's own message, and it frees the key. A missing `Idempotency-Key`, a body that is not JSON, an unknown key, a missing or unknown `from`, or a missing or non-integer `amount_minor` is 400 `invalid_request`.",
        security: [{ partnerKey: [] }],
        parameters: [MEMBER_HEADER_PARAM, idempotency_key(true)],
        requestBody: dash_move_body,
        responses: {
          200: {
            ...ok(
              "A retry with the same Idempotency-Key and body, replaying the first answer. Money is in integer USD minor units unless a field says otherwise.",
              ref("PartnerDashboardTransfer")
            ),
            headers: NO_STORE,
          },
          201: {
            ...ok(
              "The transfer and the balances it leaves. Money is in integer USD minor units unless a field says otherwise.",
              ref("PartnerDashboardTransfer")
            ),
            headers: NO_STORE,
          },
          ...dash_write_problems(400, 401, 403, 404, 409, 422, 429, 500),
        },
      },
    },
    {
      route: "partner-api/routes/dashboard.withdrawals",
      path: "/api/partner/v1/dashboard/withdrawals",
      method: "post",
      op: {
        operationId: "create_dashboard_withdrawal",
        summary: "Withdraw from savings or investments",
        description:
          "Withdraws `amount_minor` out of the account `from` names, by the dashboard withdrawal's rules. A savings withdrawal makes a pending payout at once, carried as `payout`; an investments withdrawal goes `pending`, and its payout comes on approval. `Idempotency-Key` is required: the same key and body for 24 hours replays the first answer as a 200 with no second withdrawal, the same key with another body is 409 `idempotency_conflict`, and a retry while the first is still running is that 409 with `Retry-After`. A refusal the rules make, such as more than the balance holds, is 422 `unprocessable` whose `detail` is the dashboard's own message, and it frees the key. A missing `Idempotency-Key`, a body that is not JSON, an unknown key, a missing or unknown `from`, or a missing or non-integer `amount_minor` is 400 `invalid_request`.",
        security: [{ partnerKey: [] }],
        parameters: [MEMBER_HEADER_PARAM, idempotency_key(true)],
        requestBody: dash_move_body,
        responses: {
          200: {
            ...ok(
              "A retry with the same Idempotency-Key and body, replaying the first answer. Money is in integer USD minor units unless a field says otherwise.",
              ref("PartnerDashboardWithdrawal")
            ),
            headers: NO_STORE,
          },
          201: {
            ...ok(
              "The withdrawal, the payout a savings withdrawal made, and the balances it leaves. Money is in integer USD minor units unless a field says otherwise.",
              ref("PartnerDashboardWithdrawal")
            ),
            headers: NO_STORE,
          },
          ...dash_write_problems(400, 401, 403, 404, 409, 422, 429, 500),
        },
      },
    },
  ];
}

/** the two moves' body: which account the money leaves, and how much */
const dash_move_body = {
  required: true,
  content: {
    "application/json": {
      schema: {
        type: "object",
        required: ["from", "amount_minor"],
        properties: {
          from: {
            type: "string",
            enum: ["savings", "investments"],
            description: "The account the money leaves.",
          },
          amount_minor: {
            type: "integer",
            description: "How much moves, in USD minor units.",
          },
        },
        additionalProperties: false,
      },
    },
  },
};

/** a dashboard write's problems: its 409 is the key's, not a gift's, and
 * while the first request runs it carries `Retry-After` */
const dash_write_problems = (...statuses: number[]) =>
  dash_write_problems_as(
    {
      ...PARTNER_STATUS_TEXT,
      422: "The dashboard's rules refuse this move: `unprocessable`, whose `detail` is the message the dashboard itself shows.",
    },
    ...statuses
  );

const dash_write_problems_as = (
  text: Record<number, string>,
  ...statuses: number[]
) => {
  const problems = partner_problems_as(
    {
      ...text,
      409: "The `Idempotency-Key` was already used with a different body, or its first request is still running (`idempotency_conflict`).",
    },
    ...statuses
  ) as Record<number, { headers?: Record<string, Json> }>;
  const conflict = problems[409];
  if (conflict) {
    problems[409] = {
      ...conflict,
      headers: {
        ...conflict.headers,
        "Retry-After": {
          description:
            "On a retry sent while the first request with this key is still running: seconds to wait before sending the same request again.",
          schema: { type: "integer", minimum: 0 },
        },
      },
    };
  }
  return problems;
};

/** what a banking call's own refusals and wise's mean */
const DASH_BANK_TEXT: Record<number, string> = {
  ...PARTNER_STATUS_TEXT,
  413: "The file is over the 4 MB limit: `invalid_request`, with a `detail` saying so.",
  415: "The file is not a PDF, JPEG, PNG or WebP, or its bytes are not the type it claims: `invalid_request`, with a `detail` saying which.",
  422: "Refused: `unprocessable`, with a `detail` saying why. Where the banking page refuses the same thing, `detail` is the page's own message; where Wise refused, `errors` lists each field as Wise names it.",
  502: "Wise, the bank-details provider, could not be reached, failed, or refused Better Giving's own credentials (`provider_error`). Better Giving has been told. Retry later.",
};

const dash_bank_problems = (...statuses: number[]) =>
  partner_problems_as(DASH_BANK_TEXT, ...statuses);

const BANK_ID_PARAM = path_param(
  "bank_id",
  { type: "string" },
  "The filed bank account's id."
);

/** a recipient's details as Wise's requirements name them */
const dash_recipient_schema = {
  type: "object",
  required: ["type", "account_holder_name", "currency", "details"],
  properties: {
    type: {
      type: "string",
      pattern: "^[\\w-]{1,64}$",
      description:
        "The requirement's `type` the details follow, such as `iban` or `aba`.",
    },
    account_holder_name: {
      type: "string",
      minLength: 1,
      maxLength: 200,
      description: "The name on the account.",
    },
    currency: {
      type: "string",
      pattern: "^[A-Za-z]{3}$",
      description: "The account's three-letter currency code.",
    },
    details: {
      type: "object",
      propertyNames: { maxLength: 100 },
      additionalProperties: {},
      description:
        "The fields that requirement lists, keyed as Wise names them (`key`), nested where Wise nests them, such as `address.country`. Each key is at most 100 characters, and the whole object at most 10,000 characters as JSON.",
    },
  },
  additionalProperties: false,
};

const json_body = (schema: Json) => ({
  required: true,
  content: { "application/json": { schema } },
});

const dash_bank_ok = (description: string, schema: string) => ({
  ...ok(description, ref(schema)),
  headers: NO_STORE,
});

/** the bank-account writes and the wise lookups that feed them */
function dash_banking_ops(): IOperation[] {
  const op = (
    route: string,
    path: string,
    method: Method,
    rest: Json & { operationId: string }
  ): IOperation => ({
    route,
    path,
    method,
    op: { security: [{ partnerKey: [] }], ...rest },
  });
  return [
    op(
      "partner-api/routes/dashboard.banking.$bank_id",
      "/api/partner/v1/dashboard/banking/{bank_id}",
      "delete",
      {
        operationId: "delete_dashboard_bank_method",
        summary: "Delete one of the nonprofit's filed bank accounts",
        description:
          "Deletes the bank account by the banking page's rule: the default can't go while another approved account could take its place, which is 422 `unprocessable` whose `detail` is the page's message. Every member with money access is emailed that the account was removed. Another nonprofit's account, or an id that is not one, is 404 `not_found`, and so is a repeated DELETE, which sends nothing.",
        parameters: [MEMBER_HEADER_PARAM, BANK_ID_PARAM],
        responses: {
          200: dash_bank_ok(
            "The account is deleted.",
            "PartnerDashboardBankDeleted"
          ),
          ...dash_bank_problems(400, 401, 403, 404, 422, 429, 500),
        },
      }
    ),
    op(
      "partner-api/routes/dashboard.banking.$bank_id.default",
      "/api/partner/v1/dashboard/banking/{bank_id}/default",
      "post",
      {
        operationId: "set_dashboard_default_bank",
        summary: "Make a filed bank account the default payout method",
        description:
          "Sets the default bank account for automatic payouts (and referral commissions) and sends the nonprofit the same notice as Set Default on the banking page. Manual wires can go to a different account. Only an approved account can be the default. Any other is 422 `unprocessable` whose `detail` is the page's message. One that already is the default answers the same 200 and sends nothing, so a retry is safe without a key. Another nonprofit's account, or an id that is not one, is 404 `not_found`. No body is read.",
        parameters: [MEMBER_HEADER_PARAM, BANK_ID_PARAM],
        responses: {
          200: dash_bank_ok(
            "The account as it now stands.",
            "PartnerDashboardBankDefault"
          ),
          ...dash_bank_problems(400, 401, 403, 404, 422, 429, 500),
        },
      }
    ),
    op(
      "partner-api/routes/dashboard.banking.currencies",
      "/api/partner/v1/dashboard/banking/currencies",
      "get",
      {
        operationId: "get_dashboard_bank_currencies",
        summary: "List the currencies a bank account can be added in",
        description:
          "The currencies Wise, the bank-details provider, can pay out in, as Wise lists them. A Wise failure is 502 `provider_error`.",
        parameters: [MEMBER_HEADER_PARAM],
        responses: {
          200: dash_bank_ok(
            "The currencies, in Wise's order.",
            "PartnerDashboardBankCurrencies"
          ),
          ...dash_bank_problems(400, 401, 403, 404, 429, 500, 502),
        },
      }
    ),
    op(
      "partner-api/routes/dashboard.banking.requirements",
      "/api/partner/v1/dashboard/banking/requirements",
      "get",
      {
        operationId: "get_dashboard_bank_requirements",
        summary: "Get the fields a bank account in a currency needs",
        description:
          "Asks Wise for a USD quote into `currency`, then for the account fields that quote's route needs: the same form the banking page shows, as Wise's account requirements (one entry per account type, each with its field groups). Keep `quote_id` for the follow-up POST. A missing or malformed `currency` or `amount_minor` is 400 `invalid_request`; Wise refusing the currency is 422 `unprocessable`; a Wise failure is 502 `provider_error`.",
        parameters: [
          MEMBER_HEADER_PARAM,
          {
            name: "currency",
            in: "query",
            required: true,
            description: "The account's three-letter currency code.",
            schema: { type: "string", pattern: "^[A-Za-z]{3}$" },
          },
          {
            name: "amount_minor",
            in: "query",
            required: false,
            description:
              "The monthly donations the nonprofit expects, in USD minor units, which can change the fields a route needs. Default 100000 ($1,000), the banking page's.",
            schema: { type: "integer", minimum: 1, maximum: 999_999_999_999 },
          },
        ],
        responses: {
          200: dash_bank_ok(
            "The quote and the account requirements Wise gave for it.",
            "PartnerDashboardBankRequirements"
          ),
          ...dash_bank_problems(400, 401, 403, 404, 422, 429, 500, 502),
        },
      }
    ),
    op(
      "partner-api/routes/dashboard.banking.requirements",
      "/api/partner/v1/dashboard/banking/requirements",
      "post",
      {
        operationId: "refresh_dashboard_bank_requirements",
        summary:
          "Refresh the fields a bank account needs from the answers so far",
        description:
          "Sends the details filled in so far to Wise against `quote_id`, and answers the requirements again: a field marked `refreshRequirementsOnChange`, such as a country or an account type, can add fields the first answer did not list. Nothing is stored, so it needs no key. A body that is not JSON, an unknown key, or a missing or malformed field is 400 `invalid_request`; Wise refusing the quote or the details is 422 `unprocessable`; a Wise failure is 502 `provider_error`.",
        parameters: [MEMBER_HEADER_PARAM],
        requestBody: json_body({
          type: "object",
          required: ["quote_id", "recipient"],
          properties: {
            quote_id: {
              type: "string",
              pattern: "^[\\w-]{1,64}$",
              description: "The `quote_id` the GET answered.",
            },
            recipient: dash_recipient_schema,
          },
          additionalProperties: false,
        }),
        responses: {
          200: dash_bank_ok(
            "The account requirements for these answers.",
            "PartnerDashboardBankRequirements"
          ),
          ...dash_bank_problems(400, 401, 403, 404, 422, 429, 500, 502),
        },
      }
    ),
    op(
      "partner-api/routes/dashboard.banking.documents",
      "/api/partner/v1/dashboard/banking/documents",
      "post",
      {
        operationId: "upload_dashboard_bank_document",
        summary: "Upload a bank statement",
        description:
          "Stores a bank statement privately for an application to name, checked as the banking page's upload is: a PDF, JPEG, PNG or WebP of at most 4 MB, whose bytes are the type it claims. Send the file as the raw body with its type as `Content-Type`; with `application/octet-stream`, the `filename` extension names the type. A wrong type or bytes that don't match it is 415, a larger file is 413, a missing `filename` is 400; each is `invalid_request`. Nobody can open the file until an application holding it is confirmed.",
        parameters: [
          MEMBER_HEADER_PARAM,
          {
            name: "filename",
            in: "query",
            required: true,
            description:
              "The file's name, such as `statement.pdf`. Only its extension is used, and only when the type is not sent.",
            schema: { type: "string", minLength: 1 },
          },
        ],
        requestBody: {
          required: true,
          content: Object.fromEntries(
            [
              "application/pdf",
              "image/jpeg",
              "image/png",
              "image/webp",
              "application/octet-stream",
            ].map((t) => [
              t,
              { schema: { type: "string", contentMediaType: t } },
            ])
          ),
        },
        responses: {
          201: {
            ...ok(
              "The stored statement's id, for `document_id` on an application.",
              ref("PartnerDashboardBankDocument")
            ),
            headers: NO_STORE,
          },
          ...dash_bank_problems(400, 401, 403, 404, 413, 415, 429, 500),
        },
      }
    ),
    op(
      "partner-api/routes/dashboard.banking.applications",
      "/api/partner/v1/dashboard/banking/applications",
      "post",
      {
        operationId: "create_dashboard_bank_application",
        summary: "Ask to add a bank account",
        description:
          "Creates the account at Wise from the details its requirements asked for, and stores a request for it with the uploaded statement. The member is emailed a link to the page where they confirm it. Until then the request waits `awaiting_confirmation`, for 72 hours at most, and is listed in the banking body's `pending_applications`: nothing is filed for review and no money can go to it until it is confirmed. `Idempotency-Key` is required: the same key, body and member for 24 hours replays the first answer as a 200 with no second request, the same key with another body or from another member is 409 `idempotency_conflict`, and a retry while the first is still running is that 409 with `Retry-After`. Each refusal is 422 `unprocessable` and frees the key: a `document_id` that is not a statement this nonprofit uploaded; ten accounts already, counting open requests; an account already filed, here or by another nonprofit, or already waiting for confirmation; and Wise refusing the details, with `errors` naming each field as Wise does. A missing `Idempotency-Key`, a body that is not JSON, an unknown key, or a missing or malformed field is 400 `invalid_request`. A Wise failure is 502 `provider_error`, and the key stays held for a minute.",
        parameters: [MEMBER_HEADER_PARAM, idempotency_key(true)],
        requestBody: json_body({
          ...dash_recipient_schema,
          required: [...dash_recipient_schema.required, "document_id"],
          properties: {
            ...dash_recipient_schema.properties,
            document_id: {
              type: "string",
              minLength: 1,
              maxLength: 200,
              description: "The `document_id` the statement upload answered.",
            },
          },
        }),
        responses: {
          200: dash_bank_ok(
            "A retry with the same Idempotency-Key and body, replaying the first answer.",
            "PartnerDashboardBankApplication"
          ),
          201: dash_bank_ok(
            "The request, waiting for confirmation.",
            "PartnerDashboardBankApplication"
          ),
          ...dash_write_problems_as(
            DASH_BANK_TEXT,
            400,
            401,
            403,
            404,
            409,
            422,
            429,
            500,
            502
          ),
        },
      }
    ),
  ];
}

let built: readonly IOperation[] | undefined;

/** built on first use, not at import: [openapi.json] is imported at server
 * boot, and a schema `wire_schema` can't convert throws */
export function operations(): readonly IOperation[] {
  built ??= [
    ...public_ops().map((o) => ({
      ...o,
      op: { ...o.op, tags: ["public"], security: [] },
    })),
    ...connector_ops().map((o) => ({
      ...o,
      op: { ...o.op, tags: ["connector"] },
    })),
    ...partner_ops().map((o) => ({
      ...o,
      op: { ...o.op, tags: ["partner"] },
    })),
  ];
  return built;
}

/** the `{code, message}` object every error response carries; each surface
 * narrows `code` to the codes its routes send */
const ERROR_DETAIL = {
  type: "object",
  required: ["code", "message"],
  properties: { code: { type: "string" }, message: { type: "string" } },
};

const error_of = (codes: readonly string[]) => ({
  allOf: [ref("ErrorDetail")],
  properties: { code: { type: "string", enum: [...codes] } },
});

const API_ERROR = {
  type: "object",
  required: ["error"],
  properties: { error: error_of(Object.keys(API_ERROR_STATUS)) },
};

const CONNECTOR_PROBLEM = {
  type: "object",
  description:
    "RFC 9457 problem details, plus `error` in the public API's shape.",
  required: ["code", "status", "error"],
  properties: {
    code: { type: "string", enum: [...PROBLEM_CODES] },
    status: { type: "integer" },
    detail: { type: "string" },
    errors: {
      type: "array",
      items: {
        type: "object",
        required: ["path", "message"],
        properties: { path: { type: "string" }, message: { type: "string" } },
      },
    },
    error: error_of(PROBLEM_CODES),
  },
};

const PARTNER_PROBLEM = {
  type: "object",
  description:
    "RFC 9457 problem details, in the connector's shape. `minimum_minor` comes with `below_minimum` when the platform minimum applied, in the request's currency, or in USD when the request names none; `count` and `limit` with `endpoint_limit`.",
  required: ["code", "status", "error"],
  properties: {
    code: { type: "string", enum: [...PARTNER_PROBLEM_CODES] },
    status: { type: "integer" },
    detail: { type: "string" },
    errors: CONNECTOR_PROBLEM.properties.errors,
    minimum_minor: { type: "integer", minimum: 0 },
    previous_secret_until: {
      type: "string",
      format: "date-time",
      description: "With `rotation_in_flight`: when the overlap ends.",
    },
    count: {
      type: "integer",
      minimum: 0,
      description: "With `endpoint_limit`: the webhook endpoints held.",
    },
    limit: {
      type: "integer",
      minimum: 0,
      description: "With `endpoint_limit`: the most a nonprofit may hold.",
    },
    error: error_of(PARTNER_PROBLEM_CODES),
  },
};

const NULLABLE_TIME = { type: ["string", "null"], format: "date-time" };

const PARTNER_WEBHOOK_ENDPOINT = {
  type: "object",
  description:
    "A place the nonprofit's events are posted. Never carries a secret: `last4` names which one signs.",
  required: [
    "id",
    "url",
    "types",
    "state",
    "test_required",
    "last4",
    "consecutive_failures",
    "last_success_at",
    "last_failure_at",
    "last_failure_status",
    "created_at",
    "updated_at",
  ],
  properties: {
    id: { type: "string", format: "uuid" },
    url: { type: "string", format: "uri" },
    types: {
      type: "array",
      items: { type: "string", enum: [...EVENT_TYPES] },
    },
    state: {
      type: "string",
      enum: ["enabled", "awaiting_test", "paused", "disabled"],
      description:
        "Only `enabled` is sent to. `awaiting_test` is every new endpoint and every changed url, until a signed test is answered with a 2xx; `paused` is the partner's; `disabled` is 14 failed deliveries in a row, and a passing test brings it back. An endpoint that predates this API carries its old delivery host as its url: `enabled` when that host is a public lowercase name, otherwise `disabled` with no failures, and a test of it is refused until a `PATCH` gives it a url that can be reached (which returns it to `awaiting_test`).",
    },
    test_required: {
      type: "boolean",
      description: "True in `awaiting_test`: send `POST /{id}/test`.",
    },
    last4: {
      type: "string",
      description:
        "The last four characters of the signing secret as it was shown to you, without the `whsec_` prefix and the `=` padding.",
    },
    previous_last4: {
      type: "string",
      description:
        "While a rotation's overlap holds: the old secret's last four, which still signs beside the new one.",
    },
    previous_secret_until: {
      type: "string",
      format: "date-time",
      description:
        "While a rotation's overlap holds: when the old secret stops signing.",
    },
    consecutive_failures: { type: "integer", minimum: 0 },
    last_success_at: NULLABLE_TIME,
    last_failure_at: NULLABLE_TIME,
    last_failure_status: { type: ["integer", "null"] },
    created_at: { type: "string", format: "date-time" },
    updated_at: { type: "string", format: "date-time" },
  },
};

const PARTNER_WEBHOOK_ENDPOINT_SECRET = {
  allOf: [ref("PartnerWebhookEndpoint")],
  type: "object",
  required: ["secret"],
  properties: {
    secret: {
      type: "string",
      description:
        "The `whsec_` signing secret, in this answer only. Store it now: nothing returns it again.",
    },
  },
};

const PARTNER_WEBHOOK_DELIVERY = {
  type: "object",
  description: "One event's delivery to one endpoint.",
  required: [
    "event_id",
    "type",
    "result",
    "attempts",
    "last_attempt_at",
    "last_status",
    "next_attempt_at",
    "created_at",
  ],
  properties: {
    event_id: {
      type: "string",
      description: "The envelope's `id`; a signed test's starts `test_`.",
    },
    type: { type: "string" },
    result: {
      type: "string",
      enum: ["delivered", "failed", "retrying", "abandoned"],
      description:
        "`retrying` until 72 hours pass (then `abandoned`); `failed` is a signed test that was not answered with a 2xx.",
    },
    attempts: { type: "integer", minimum: 0 },
    last_attempt_at: NULLABLE_TIME,
    last_status: {
      type: ["integer", "null"],
      description: "The status the endpoint answered; null with no answer.",
    },
    next_attempt_at: NULLABLE_TIME,
    created_at: {
      type: "string",
      format: "date-time",
      description:
        "When the 72 hours began: reset by a resend, a resume or a passing test.",
    },
  },
};

const PARTNER_WEBHOOK_TEST = {
  type: "object",
  required: ["delivered", "status", "at", "excerpt", "reason", "endpoint"],
  properties: {
    delivered: {
      type: "boolean",
      description: "The endpoint answered with a 2xx.",
    },
    status: { type: ["integer", "null"] },
    at: { type: "string", format: "date-time" },
    excerpt: {
      type: "string",
      maxLength: 500,
      description: "The first 500 characters of the endpoint's answer.",
    },
    reason: {
      type: ["string", "null"],
      enum: [
        "redirect",
        "timeout",
        "unreachable",
        "invalid_certificate",
        "refused_url",
        null,
      ],
      description:
        "Why nothing was delivered when it was not the endpoint's answer: a redirect (never followed), no answer in 10 seconds, a host that could not be reached, a certificate that does not verify, or a url that is refused (not https on port 443, or a name or address that is not public).",
    },
    endpoint: ref("PartnerWebhookEndpoint"),
  },
};

/** the OpenAPI 3.1 document for the public read API, connector v1 and
 * partner v1, with `origin` as its server */
export function openapi_doc(origin: string) {
  const paths: Record<string, Record<string, Json>> = {};
  for (const { path, method, op } of operations()) {
    paths[path] = { ...paths[path], [method]: op };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "Better Giving API",
      version: "1.0.0",
      description:
        'Public reads need no key. Connector v1 and partner v1 each act for one nonprofit with a key sent as `Authorization: Bearer <key>`. Public errors are `{"error": {"code", "message"}}`; connector and partner errors are `application/problem+json` carrying the same `error` object.',
      contact: { name: "Better Giving", url: `${origin}/agents` },
    },
    servers: [{ url: origin }],
    tags: [
      { name: "public", description: "Unauthenticated public reads." },
      {
        name: "connector",
        description: "Connector v1: a nonprofit's campaigns, forms and gifts.",
      },
      {
        name: "partner",
        description:
          "Partner v1: a hosted donation site taking gifts for one nonprofit. Enum values grow within v1, error `code`s included: ignore one you don't recognize rather than failing on it.",
      },
    ],
    paths,
    webhooks: partner_webhooks(),
    components: {
      securitySchemes: {
        connectorKey: {
          type: "http",
          scheme: "bearer",
          description: "A connector API key, from `/connector/v1/exchange`.",
        },
        partnerKey: {
          type: "http",
          scheme: "bearer",
          description:
            "A partner API key (`spk_…`), minted by Better Giving staff for one nonprofit.",
        },
      },
      schemas: {
        ErrorDetail: ERROR_DETAIL,
        ApiError: API_ERROR,
        ConnectorProblem: CONNECTOR_PROBLEM,
        PartnerProblem: PARTNER_PROBLEM,
        PartnerReadiness: PARTNER_READINESS,
        PartnerAvailability: PARTNER_AVAILABILITY,
        PartnerBalance: PARTNER_BALANCE,
        PartnerBalanceEntry: PARTNER_BALANCE_ENTRY,
        PartnerBalanceMarked: PARTNER_BALANCE_MARKED,
        PartnerHistoryItem: PARTNER_HISTORY_ITEM,
        PartnerDashboard: PARTNER_DASHBOARD,
        PartnerDashboardPayouts: PARTNER_DASHBOARD_PAYOUTS,
        PartnerDashboardGrants: PARTNER_DASHBOARD_GRANTS,
        PartnerDashboardSavings: PARTNER_DASHBOARD_SAVINGS,
        PartnerDashboardInvestments: PARTNER_DASHBOARD_INVESTMENTS,
        PartnerDashboardBanking: PARTNER_DASHBOARD_BANKING,
        PartnerDashboardBankMethod: PARTNER_DASHBOARD_BANK_METHOD,
        PartnerDashboardBankCurrencies: PARTNER_DASHBOARD_BANK_CURRENCIES,
        PartnerDashboardBankRequirements: PARTNER_DASHBOARD_BANK_REQUIREMENTS,
        PartnerDashboardBankDocument: PARTNER_DASHBOARD_BANK_DOCUMENT,
        PartnerDashboardBankApplication: PARTNER_DASHBOARD_BANK_APPLICATION,
        PartnerDashboardBankDefault: PARTNER_DASHBOARD_BANK_DEFAULT,
        PartnerDashboardBankDeleted: PARTNER_DASHBOARD_BANK_DELETED,
        PartnerDashboardReferrals: PARTNER_DASHBOARD_REFERRALS,
        PartnerDashboardEarnings: PARTNER_DASHBOARD_EARNINGS,
        PartnerDashboardRefPayouts: PARTNER_DASHBOARD_REF_PAYOUTS,
        PartnerDashboardPayoutMinimum: PARTNER_DASHBOARD_PAYOUT_MINIMUM,
        PartnerDashboardAllocation: PARTNER_DASHBOARD_ALLOCATION,
        PartnerDashboardTransfer: PARTNER_DASHBOARD_TRANSFER,
        PartnerDashboardWithdrawal: PARTNER_DASHBOARD_WITHDRAWAL,
        PartnerWalletHosts: PARTNER_WALLET_HOSTS,
        PartnerAssistantConnections: PARTNER_ASSISTANT_CONNECTIONS,
        PartnerPayment: PARTNER_PAYMENT,
        PartnerPaymentEvent: PARTNER_PAYMENT_EVENT,
        PartnerPaymentUpdated: PARTNER_PAYMENT_UPDATED,
        PartnerReversal: PARTNER_REVERSAL,
        PartnerPayoutSettled: PARTNER_PAYOUT_SETTLED,
        PartnerPayoutReturned: PARTNER_PAYOUT_RETURNED,
        PartnerRecurring: PARTNER_RECURRING,
        PartnerRecurringEvent: PARTNER_RECURRING_EVENT,
        PartnerRecurringCharged: PARTNER_RECURRING_CHARGED,
        PartnerWebhookEndpoint: PARTNER_WEBHOOK_ENDPOINT,
        PartnerWebhookEndpointSecret: PARTNER_WEBHOOK_ENDPOINT_SECRET,
        PartnerWebhookDelivery: PARTNER_WEBHOOK_DELIVERY,
        PartnerWebhookTest: PARTNER_WEBHOOK_TEST,
      },
    },
  };
}
