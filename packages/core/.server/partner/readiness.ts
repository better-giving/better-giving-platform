import { createHash } from "node:crypto";
import { ADDRESS_LINES, EIN, LEGAL_NAME } from "@better-giving/brand";
import { chains, is_custom, tokens_list } from "@better-giving/crypto";
import { eq, sql } from "drizzle-orm";
import { CHARIOT_CONNECT_SDK } from "@/constants/chariot";
import {
  DEDUCTIBILITY_STATEMENT,
  logo_url,
  MIN_DONATION_USD,
} from "@/constants/common";
import {
  chariot_connect_id,
  paypal_client_id,
  stripe_pk,
} from "@/constants/env";
import { paypal_currencies } from "@/constants/paypal";
import { PRIVACY_POLICY_PATH, TERMS_OF_USE_DONOR_PATH } from "@/constants/urls";
import {
  all_method_ids,
  fee_terms,
  freqs_shown,
  type IFeeTerms,
  tip_formats,
} from "@/donations/form-terms";
import { snap, to_units } from "@/helpers/decimal";
import { currency_precision, from_stripe_amount } from "@/helpers/stripe";
import type { IMsg } from "@/queue/types";
import type { DonateMethodId, TFrequency } from "@/schemas";
import { connect_status, mirror_of } from "@/stripe-connect/readiness";
import { is_deposit_chain } from "../deposit-addr";
import { base_url, nowpayments, paypal } from "../env";
import { open_coins } from "../open-coins";
import type { DbOrTx } from "../pg/queries/helpers";
import { npos } from "../pg/schema/npo";
import { partner_tenants } from "../pg/schema/partner";
import { gift_currencies, type ICurrency } from "./currencies";
import { emit_event, push_events, revised_part } from "./events";
import { min_gift_minor, to_minor, usd_rate } from "./money";
import { decimal_str } from "./payment-read";
import { type IWalletHostRow, list_wallet_hosts } from "./wallet-hosts";

export const RAILS = [
  "card",
  "ach",
  "apple_pay",
  "google_pay",
  "paypal",
  "venmo",
  "daf",
  "crypto",
  "stock",
  "ira_qcd",
  "check",
] as const;
export type Rail = (typeof RAILS)[number];

export const RAIL_STATES = [
  "active",
  "pending",
  "inactive",
  "unrequested",
] as const;
type RailState = (typeof RAIL_STATES)[number];
type Interval = "weekly" | "monthly" | "yearly";

interface IFeeRule {
  percent: number;
  fixed_minor: number;
  cap_minor?: number;
  round_up_minor?: number;
}

/** a method's limits on a gift in one currency, in that currency's minor units.
 * a limit nobody states is left out */
interface ICurrencyLimits {
  /** of the gift part */
  min_gift_minor?: number;
  /** of the four parts together */
  max_total_minor?: number;
  max_recurring_total_minor?: number;
}

interface IRail {
  /** the checkout method whose tab offers it. absent where a nonprofit has no
   * setting to turn it off */
  method?: DonateMethodId;
  /** the platform credential checkout needs for it */
  configured: () => boolean;
  fee: IFeeTerms;
  /** minor units of the gift's currency checkout rounds its total up to a
   * multiple of: one on stripe's rails (`donation_amounts`), the whole dollar
   * on daf (`whole_dollar_amounts`), both in common/amounts. the daf top-up
   * lands on the fee allowance when the donor covers fees, else on the tip.
   * absent where checkout doesn't round up: paypal truncates and crypto
   * doesn't round */
  round_up_minor?: number;
  /** checkout offers it at the frequencies the nonprofit picked */
  recurring: boolean;
  /** whether it takes a gift in the currency. absent where it takes usd only */
  takes?: (currency: string) => boolean;
  /** the smallest gift, in usd. absent where the nonprofit's checkout has none
   * (a pledge) or each coin has its own */
  min_usd?: number;
  /** the largest totals it takes: its processor's limit, or our own for
   * paypal. absent where there is none */
  max?: (
    currency: string
  ) => Pick<ICurrencyLimits, "max_total_minor" | "max_recurring_total_minor">;
  /** a nonprofit's connected stripe account, when it has one, can hold the
   * rail back (`connect_status`); paypal, daf and crypto have no such account */
  connected_account?: true;
  /** the donor sends it, by mail or through their broker or custodian: nothing
   * is charged */
  pledge?: true;
}

const has_stripe = () => !!stripe_pk;
const has_paypal = () => !!paypal_client_id;

/** `major` in minor units, rounded down */
const minor_under = (major: number, currency: string) =>
  Math.floor(snap(major * 10 ** currency_precision(currency)));

/** the largest amount of `digits` digits stripe takes, which it counts in its
 * own smallest unit. https://docs.stripe.com/currencies#minimum-and-maximum-charge-amounts */
const stripe_max = (digits: number) => (currency: string) => ({
  max_total_minor: minor_under(
    from_stripe_amount(10 ** digits - 1, currency),
    currency
  ),
});

const card_like: IRail = {
  method: "stripe",
  configured: has_stripe,
  fee: fee_terms.stripe,
  round_up_minor: 1,
  recurring: true,
  takes: () => true,
  min_usd: MIN_DONATION_USD,
  // stripe refuses an american express charge past nine digits
  max: stripe_max(12),
  connected_account: true,
};

const pledged: Omit<IRail, "method"> = {
  configured: () => true,
  fee: { rate: 0 },
  recurring: false,
  pledge: true,
};

// in apps/platform/src/components/donation, paypal and venmo mount inside the
// card tab (methods/stripe/form.tsx), so they follow the `stripe` method; venmo
// is one-time only (methods/paypal.tsx)
const RAIL: Record<Rail, IRail> = {
  card: card_like,
  apple_pay: card_like,
  google_pay: card_like,
  ach: {
    method: "stripe_bank",
    configured: has_stripe,
    fee: fee_terms.stripe_bank,
    round_up_minor: 1,
    recurring: true,
    min_usd: MIN_DONATION_USD,
    max: stripe_max(8),
    connected_account: true,
  },
  paypal: {
    method: "stripe",
    configured: has_paypal,
    fee: fee_terms.paypal,
    recurring: true,
    takes: (currency) => currency in paypal_currencies,
    min_usd: MIN_DONATION_USD,
    // our cap on what a paypal cycle bills (`CYCLE_CAP`)
    max: (currency) => ({
      max_recurring_total_minor: to_minor(100_000, currency) - 1,
    }),
  },
  venmo: {
    method: "stripe",
    configured: has_paypal,
    fee: fee_terms.paypal,
    recurring: false,
    min_usd: MIN_DONATION_USD,
  },
  daf: {
    method: "daf",
    configured: () => !!chariot_connect_id,
    fee: fee_terms.daf,
    round_up_minor: 100,
    recurring: false,
    min_usd: MIN_DONATION_USD,
  },
  crypto: {
    method: "crypto",
    configured: () => !!nowpayments.api_key,
    fee: fee_terms.crypto,
    recurring: false,
  },
  stock: { ...pledged, method: "stocks" },
  ira_qcd: { ...pledged, method: "ira_qcd" },
  // anyone can mail us a check for any nonprofit, whatever methods it has on:
  // its donate page says how (apps/platform/src/routes/donate.$id/faq.tsx)
  check: pledged,
};

const INTERVAL: Partial<Record<TFrequency, Interval>> = {
  weekly: "weekly",
  monthly: "monthly",
  annual: "yearly",
};

const usd_cents = (usd: number) => to_units(usd, 2);

function fee_rule({ fee, round_up_minor }: IRail): IFeeRule {
  return {
    percent: fee.rate,
    fixed_minor: usd_cents(fee.flat ?? 0),
    ...(fee.cap === undefined ? {} : { cap_minor: usd_cents(fee.cap) }),
    ...(round_up_minor === undefined ? {} : { round_up_minor }),
  };
}

/** the memo flags nowpayments reports per token. the committed token data
 * (packages/crypto `generated/tokens`) carries neither, so every coin reads
 * as not requiring one */
export interface IMemoFlags {
  extra_id_exists?: boolean;
  extra_id_optional?: boolean;
}

/** a deposit memo is mandatory only where the coin has one and it isn't optional */
export const memo_required_of = (t: IMemoFlags): boolean =>
  t.extra_id_exists === true && t.extra_id_optional !== true;

/** how a gift can be made in the currency: the methods that take it, whether or
 * not the nonprofit offers them, which its rails say */
const currency_option = ({ code, upusd }: ICurrency) => ({
  code,
  decimals: currency_precision(code),
  usd_per_unit: decimal_str(usd_rate(code, upusd)),
  methods: Object.fromEntries(
    RAILS.flatMap((rail): [Rail, ICurrencyLimits][] => {
      const { takes, min_usd, max } = RAIL[rail];
      if (code !== "USD" && !takes?.(code)) return [];
      return [
        [
          rail,
          {
            ...(min_usd !== undefined && {
              min_gift_minor: min_gift_minor(code, upusd, min_usd),
            }),
            ...max?.(code),
          },
        ],
      ];
    })
  ) as Partial<Record<Rail, ICurrencyLimits>>,
});

type IsOpen = Awaited<ReturnType<typeof open_coins>>;

/** the open coins, less a custom token on a chain with no deposit address:
 * checkout's crypto intent refuses it (`$/donation-intents/crypto`) */
const coins = (is_open: IsOpen) =>
  tokens_list
    .filter((x) => !is_custom(x.id) || is_deposit_chain(x.network))
    .filter(is_open)
    .map((x) => ({
      coin: x.code,
      ticker: x.symbol,
      name: x.name,
      network: x.network,
      network_name: chains[x.network].name,
      memo_required: memo_required_of(x as IMemoFlags),
      // a custom token's logo is a path on the site; the integrator renders it
      // on its own origin
      logo: is_custom(x.id) ? `${base_url}${x.logo}` : logo_url(x.logo),
    }));

const clients = () => [
  ...(stripe_pk ? [{ name: "stripe", publishable_key: stripe_pk }] : []),
  ...(paypal_client_id
    ? [
        {
          name: "paypal",
          publishable_key: paypal_client_id,
          // paypal's live script refuses a sandbox client id, so the host comes
          // from the stage's settings. both script addresses:
          // https://developer.paypal.com/sdk/js/set-up
          sdk_url: `${paypal.web_url}/web-sdk/v6/core`,
        },
      ]
    : []),
  ...(chariot_connect_id
    ? [
        {
          name: "chariot",
          publishable_key: chariot_connect_id,
          sdk_url: CHARIOT_CONNECT_SDK,
        },
      ]
    : []),
];

interface INpoCheckout {
  active: boolean;
  donate_methods: DonateMethodId[] | null;
  donate_frequencies: TFrequency[] | null;
  stripe_account_id: string | null;
  stripe_charges_enabled: boolean;
  stripe_payouts_enabled: boolean;
  stripe_details_submitted: boolean;
  stripe_requirements_due: string[];
  stripe_deauthorized_at: string | null;
}

/** the state a rail that runs on stripe is in. a nonprofit with no connected
 * account is `active`: checkout charges it anyway (the account only decides
 * where the money settles; none settles pooled, `routed_account`). once there
 * is an account its state applies: `pending` while stripe reviews it, and not
 * chargeable (`inactive`) while the nonprofit has to finish or has left */
function account_state(npo: INpoCheckout): RailState {
  if (npo.stripe_account_id === null) return "active";
  switch (connect_status(mirror_of(npo), npo.stripe_deauthorized_at)) {
    case "ready":
      return "active";
    case "pending":
      return "pending";
    default:
      return "inactive";
  }
}

function body_of(
  npo: INpoCheckout,
  wallet_hosts: IWalletHostRow[],
  is_open: IsOpen,
  currencies: ICurrency[]
) {
  const methods = npo.donate_methods ?? all_method_ids;
  const recurring = (freqs_shown(npo.donate_frequencies ?? undefined) ?? [])
    .map((f) => INTERVAL[f])
    .filter((x) => x !== undefined);

  const state = (r: IRail): RailState => {
    if (r.method && !methods.includes(r.method)) return "unrequested";
    if (!npo.active || !r.configured()) return "inactive";
    return r.connected_account ? account_state(npo) : "active";
  };
  const per_rail = <T>(f: (rail: Rail, r: IRail) => T) =>
    Object.fromEntries(RAILS.map((x) => [x, f(x, RAIL[x])])) as Record<Rail, T>;

  const rails = per_rail((_, r) => {
    const s = state(r);
    return { state: s, offered: s === "active" };
  });
  return {
    charges_enabled: RAILS.some((x) => rails[x].offered && !RAIL[x].pledge),
    currencies: currencies.map((c) => c.code),
    currency_options: currencies.map(currency_option),
    sponsor: {
      legal_name: LEGAL_NAME,
      ein: EIN,
      address: [...ADDRESS_LINES],
      deductibility_statement: DEDUCTIBILITY_STATEMENT,
      terms_url: `${base_url}${TERMS_OF_USE_DONOR_PATH}`,
      privacy_url: `${base_url}${PRIVACY_POLICY_PATH}`,
    },
    clients: clients(),
    rails,
    intervals: per_rail((x, r) =>
      rails[x].offered && r.recurring ? recurring : []
    ),
    fee_rules: per_rail((_, r) => fee_rule(r)),
    coins: coins(is_open),
    contribution: {
      // checkout's tip presets as fractions. not gated on the nonprofit's
      // `hide_bg_tip`: the hosted site's sponsor row is not that setting
      options: tip_formats
        .map(Number)
        .filter((n) => Number.isFinite(n))
        .map((n) => n / 100),
      starts_at: null,
    },
    wallet_hosts,
  };
}

export type ReadinessBody = ReturnType<typeof body_of> & { revision: number };

/** JSON with every object's keys sorted, so equal bodies hash equal */
const stable_json = (x: unknown): string =>
  JSON.stringify(x, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        )
      : v
  );

/** the hash of the part a revision covers, the revision itself left out */
export const fingerprint_of = (body: ReturnType<typeof body_of>): string =>
  createHash("sha256")
    .update(stable_json(revised_part(body)), "utf8")
    .digest("hex");

const TENANT_PAIR = {
  revision: partner_tenants.revision,
  fingerprint: partner_tenants.fingerprint,
};

/** the nonprofit's checkout settings, its wallet rows, the open coins and the
 * currencies with their rates: what a body is made of */
async function inputs_of(
  db: DbOrTx,
  npo_id: number
): Promise<[INpoCheckout, IWalletHostRow[], IsOpen, ICurrency[]]> {
  return Promise.all([
    checkout_of(db, npo_id),
    list_wallet_hosts(db, npo_id),
    open_coins(db),
    gift_currencies(db),
  ]);
}

async function checkout_of(db: DbOrTx, npo_id: number): Promise<INpoCheckout> {
  const [npo] = await db
    .select({
      active: npos.active,
      donate_methods: npos.donate_methods,
      donate_frequencies: npos.donate_frequencies,
      stripe_account_id: npos.stripe_account_id,
      stripe_charges_enabled: npos.stripe_charges_enabled,
      stripe_payouts_enabled: npos.stripe_payouts_enabled,
      stripe_details_submitted: npos.stripe_details_submitted,
      stripe_requirements_due: npos.stripe_requirements_due,
      stripe_deauthorized_at: npos.stripe_deauthorized_at,
    })
    .from(npos)
    .where(eq(npos.id, npo_id));
  if (!npo) throw new Error(`readiness: no nonprofit ${npo_id}`);
  return npo;
}

const no_tenant = (npo_id: number) =>
  new Error(`readiness: no partner tenant for npo ${npo_id}`);

/** what the nonprofit's checkout offers, under the tenant's revision.
 *
 * the body and revision returned are always a pair stored on the tenant row:
 * the stored revision when the body hashes to the stored fingerprint, else
 * the revision that one UPDATE wrote together with the new body's fingerprint.
 * a matching body is answered from plain reads. a changed one is settled under
 * the tenant row's lock, with everything the body is made of re-read inside
 * it, so readiness calls for one tenant bump in turn and a higher revision
 * never carries an older body than a lower one. writers of those rows take no
 * such lock: a body is as fresh as the rows it read. `currency_options` is
 * outside the pair (`revised_part`): it is current in every answer, and moves
 * under the same revision */
export async function readiness(
  db: DbOrTx,
  npo_id: number,
  opts: { push?: boolean } = {}
): Promise<ReadinessBody> {
  // mint creates the tenant with the first key, so a live key always has one
  const [[tenant], inputs] = await Promise.all([
    db
      .select(TENANT_PAIR)
      .from(partner_tenants)
      .where(eq(partner_tenants.npo_id, npo_id)),
    inputs_of(db, npo_id),
  ]);
  if (!tenant) throw no_tenant(npo_id);
  const body = body_of(...inputs);
  if (tenant.fingerprint === fingerprint_of(body)) {
    return { revision: tenant.revision, ...body };
  }

  const { body: settled, msgs } = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select(TENANT_PAIR)
      .from(partner_tenants)
      .where(eq(partner_tenants.npo_id, npo_id))
      .for("update");
    if (!locked) throw no_tenant(npo_id);

    // in turn: a transaction has one connection
    const settled = body_of(
      await checkout_of(tx, npo_id),
      await list_wallet_hosts(tx, npo_id),
      await open_coins(tx),
      await gift_currencies(tx)
    );
    const fingerprint = fingerprint_of(settled);
    if (locked.fingerprint === fingerprint) {
      return {
        body: { revision: locked.revision, ...settled },
        msgs: [] as IMsg[],
      };
    }
    const [bumped] = await tx
      .update(partner_tenants)
      .set({ revision: sql`${partner_tenants.revision} + 1`, fingerprint })
      .where(eq(partner_tenants.npo_id, npo_id))
      .returning({ revision: partner_tenants.revision });
    const body = { revision: bumped.revision, ...settled };
    // the site learns of a new revision whether or not anyone read it: the
    // sweep reads every tenant's
    const msgs = await emit_event(tx, {
      npo_id,
      type: "availability.changed",
      dedupe_key: `availability:${body.revision}`,
      data: revised_part(body),
    });
    return { body, msgs };
  });
  if (opts.push !== false) await push_events(msgs);
  return settled;
}
