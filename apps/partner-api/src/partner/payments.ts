import { createHash } from "node:crypto";
import { ChariotError } from "@better-giving/chariot";
import { chains } from "@better-giving/crypto";
import { PayPalApiError } from "@better-giving/paypal";
import { and, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import Stripe from "stripe";
import type { IDonor } from "@/donations";
import { to_from } from "@/donations/helpers";
import { report_degraded, report_error } from "@/errors/report";
import { resp } from "@/helpers/https";
import type { IMsg } from "@/queue/types";
import { limit_shared, type Quota } from "$/auth/rate-limit";
import { chariot_create } from "$/donation-intents/chariot";
import { paypal_create } from "$/donation-intents/paypal";
import {
  currency_refusal,
  is_refusal,
  type Refusal,
} from "$/donation-intents/refusal";
import { stripe_create } from "$/donation-intents/stripe";
import type { Ctx, IntentResult } from "$/donation-intents/types";
import { to_fn } from "$/donation-recipient";
import { site_host } from "$/hosting/label";
import { paypal } from "$/kit/paypal";
import { push_events, whole_of } from "$/partner/events";
import { min_gift_minor, to_major } from "$/partner/money";
import { emit_payment_event } from "$/partner/payment-events";
import {
  asked_in_usd,
  ever_settled,
  is_paid,
  payment_of,
  SUPERSEDED,
} from "$/partner/payment-read";
import {
  type Interval,
  is_pledge_method,
  type Method,
  type PaymentRequest,
  type PledgeMethod,
  type RecurringRequest,
} from "$/partner/payment-schema";
import { PLEDGE_VIA, transfer_of } from "$/partner/pledge";
import {
  below_minimum,
  problem,
  provider_error,
  rate_limited,
} from "$/partner/problem";
import { readiness } from "$/partner/readiness";
import type { Db } from "$/pg/db";
import { is_unique_violation } from "$/pg/errors";
import { campaign_accepts, campaign_by_id } from "$/pg/queries/campaign";
import { donation_put, donation_tribute_upsert } from "$/pg/queries/donation";
import type { DbOrTx } from "$/pg/queries/helpers";
import { npo_program_get } from "$/pg/queries/program";
import { donations } from "$/pg/schema/donation";
import { hosted_sites } from "$/pg/schema/hosted-sites";
import {
  type IPartnerAmount,
  type IPartnerAttribution,
  type IPartnerPaymentAnswer,
  type IPartnerProviderState,
  partner_payments,
  partner_recurring,
} from "$/pg/schema/partner";
import { crypto_create } from "./crypto";
import { pledge_refusal, to_pledge } from "./pledge";

/** per donor address (or email, when the site sends none), so one donor
 * can't spend a site's whole key quota */
export const DONOR_IP_QUOTA: Quota = { max: 20, window_s: 60 };

/** a claim with no session after this long belongs to a request that died */
const CLAIM_STALE_MS = 2 * 60 * 1000;

/** a `gift_id` sent again with another request's body: `fingerprint_of` and
 * `same_choice` say what a body must repeat */
const GIFT_ID_REUSED =
  "This gift_id was already used with a different amount, currency, method, coin, ticker, shares, custodian, interval, donor page, donor email, authorization or contribution choice.";

/** the methods whose session a checkout rail makes: crypto makes its deposit in
 * `./crypto`, and a pledge has no session */
type SessionMethod = Exclude<Method, "crypto" | PledgeMethod>;

/** the checkout rail each method rides: wallets are card payments, venmo is
 * paypal's, a DAF gift rides chariot */
const VIA: Record<SessionMethod, Ctx["via"]> = {
  card: "card",
  apple_pay: "card",
  google_pay: "card",
  ach: "bank",
  paypal: "paypal",
  venmo: "paypal",
  daf: "chariot",
};

const sha256 = (x: string) => createHash("sha256").update(x).digest("hex");

const to_donor = (d: PaymentRequest["donor"]): IDonor => {
  const a = d.address;
  const address =
    a && (a.street || a.city)
      ? {
          street: a.street || undefined,
          city: a.city || undefined,
          state: a.state || undefined,
          zip_code: a.postal_code || undefined,
          country: a.country || undefined,
        }
      : undefined;
  return {
    email: d.email.toLowerCase(),
    first_name: d.first_name,
    last_name: d.last_name,
    ...(address && { address }),
  };
};

/** what makes a gift recurring: the rest of its body is a payment's */
type Plan = Pick<RecurringRequest, "interval" | "donor_page_url">;

/** what a repeat of a gift must match */
export const fingerprint_of = (r: PaymentRequest, plan?: Plan): string =>
  sha256(
    JSON.stringify([
      r.method,
      r.currency,
      r.amount.gift,
      r.amount.gift_fee_cover,
      r.amount.contribution,
      r.amount.contribution_fee_cover,
      // a repeat names the same donor, and the same authorization on a DAF
      r.donor.email.toLowerCase(),
      r.method === "daf" ? r.authorized_session_id : null,
      // a method's own, and only on it, so every other method's hash is unchanged
      ...(r.method === "crypto" ? [r.coin ?? null] : []),
      ...(r.method === "stock"
        ? [
            r.stock?.ticker ?? null,
            r.stock?.shares ?? null,
            r.stock?.contribution_shares ?? null,
          ]
        : []),
      ...(r.method === "ira_qcd" ? [r.custodian ?? null] : []),
      // a recurring gift's own, so a payment and a recurring gift under one
      // gift id never match
      ...(plan ? ["recurring", plan.interval, plan.donor_page_url] : []),
    ])
  );

/** whether a held payment was made with the request's contribution choice.
 * the flag decides settlement's base fee, so a repeat that changes it is not
 * a repeat. it is compared apart from the fingerprint, because a fingerprint
 * stored before this check holds no flag, and hashing it in would turn a
 * retry of such a payment into a conflict; every row's attribution has
 * always held the flag */
const same_choice = (
  held: { attribution: IPartnerAttribution },
  req: Pick<PaymentRequest, "contribution_offered">
) => held.attribution.contribution_offered === req.contribution_offered;

/** checkout's frequency for each interval readiness names */
const FREQUENCY: Record<Interval, Ctx["intent"]["frequency"]> = {
  weekly: "weekly",
  monthly: "monthly",
  yearly: "annual",
};

/** the recurring gift's id: its order's, so a retry that finds the order
 * names the same gift */
export const recurring_id_of = (order_id: string) => `${REC}${order_id}`;
const REC = "rec_";
/** the donation an answer is for: a recurring gift's is its order */
const donation_of = (answer_id: string) =>
  answer_id.startsWith(REC) ? answer_id.slice(REC.length) : answer_id;

/** checkout's lines in major units: the gift is `base`, the contribution is
 * the tip, and both fee covers are the fee allowance */
export const to_checkout_amount = (a: IPartnerAmount, currency: string) => ({
  base: to_major(a.gift, currency),
  tip: to_major(a.contribution, currency),
  fee_allowance: to_major(
    a.gift_fee_cover + a.contribution_fee_cover,
    currency
  ),
});

const refusal_response = (r: Refusal, currency: string): Response => {
  switch (r.kind) {
    case "below_minimum":
      return below_minimum(
        r.processor
          ? undefined
          : min_gift_minor(currency, r.upusd ?? 1, r.minimum_usd),
        r.copy
      );
    case "above_maximum":
      return problem("above_maximum", { detail: r.copy });
    case "unsupported":
      return problem("unsupported", { detail: r.copy });
    case "authorization_expired":
      return problem("authorization_expired", { detail: r.copy });
    case "invalid":
      return problem("invalid_request", { detail: r.copy });
  }
};

const answer_of = (
  via: Ctx["via"],
  result: IntentResult
): IPartnerPaymentAnswer => {
  const b = result.body;
  switch (via) {
    case "chariot":
      return {
        id: result.don_id,
        client: { provider: "chariot", token: result.don_id },
      };
    case "paypal":
      return {
        id: result.don_id,
        client: { provider: "paypal", token: String(b.tx_id) },
      };
    default:
      return {
        id: result.don_id,
        client: { provider: "stripe", token: String(b.client_secret) },
      };
  }
};

/** paypal no longer has the order or subscription asked about. only the
 * lookup's own 404 says so: a 404 from the access-token call before it is a
 * misconfiguration to report, not a missing order */
const is_gone = (err: unknown): boolean =>
  err instanceof PayPalApiError &&
  err.http_status === 404 &&
  (err.op === "get order" || err.op === "get subscription");

const ORDER_CHECK_AFTER_MS = 60 * 60 * 1000;

/** whether the donor can no longer pay a PayPal order: its donation is already
 * expired or failed (the webhook found the approved order dead, its capture
 * was refused, or a held capture was later denied; the webhook never captures
 * such an order again), or the donor has had it for over an hour and PayPal
 * has since voided it or no longer has it. any other answer, or a lookup that
 * fails another way, leaves the order as is: an order still open may yet be
 * approved */
async function order_closed(
  db: Db,
  answer: IPartnerPaymentAnswer,
  created_at: string | Date
): Promise<boolean> {
  if (answer.client.provider !== "paypal") return false;
  const [don] = await db
    .select({ status: donations.status })
    .from(donations)
    .where(eq(donations.id, answer.id));
  if (don?.status === "expired" || don?.status === "failed") return true;
  if (Date.now() - new Date(created_at).getTime() < ORDER_CHECK_AFTER_MS) {
    return false;
  }
  // paypal is asked only about an order that could still be paid
  if (!don || !["created", "intent"].includes(don.status)) return false;
  const order = await paypal.get_order(answer.client.token).catch((err) => {
    if (is_gone(err)) return "gone" as const;
    // a 404 from the token call before the lookup never releases the gift
    // id either, but it is a misconfiguration: `provider_failure` reports
    // it, and the response it builds is not used
    if (err instanceof PayPalApiError && err.http_status === 404) {
      provider_failure(err);
    }
    return null;
  });
  if (order === "gone") return true;
  // an order still `CREATED` may yet be approved, whatever its age: only one
  // paypal says is void or gone releases the gift id
  return order !== null && order.status === "VOIDED";
}

/** a kept answer holds a deposit's network by its code alone, a pledge without
 * where to send it, and neither the gift's parts in usd nor its rate: all are
 * added on every send, so a replay carries them too. the rate is the donation
 * row's. the parts are the payment row's, which a pledge's arrival restates */
const send = async (
  db: Db,
  npo_id: number,
  { deposit, pledge, ...answer }: IPartnerPaymentAnswer
) =>
  resp.json(
    {
      ...answer,
      ...(await asked_in_usd(db, npo_id, donation_of(answer.id))),
      ...(deposit && {
        deposit: { ...deposit, network_name: chains[deposit.network].name },
      }),
      ...(pledge && { transfer: await transfer_of(db, npo_id, pledge) }),
    },
    200,
    { "cache-control": "no-store" }
  );

/** the same request is being made right now, or lost its claim to a retry: not
 * a conflict, so a 503 the site retries as it would any provider answer */
const RETRY_AFTER_S = CLAIM_STALE_MS / 1000;
/** for a failure that holds no claim, released or never taken: the retry can
 * go at once */
const SHORT_RETRY_AFTER_S = 5;
const still_being_made = () =>
  provider_error(
    503,
    "This gift_id is still being created. Retry the same request.",
    RETRY_AFTER_S
  );

type Claim =
  | {
      kind: "mine";
      /** names this request's hold on the gift id: a takeover changes it, so
       * a request that lost the claim can't release or write the winner's row */
      claim_id: string;
      /** a DAF payment's id, minted before its grant so a retry of a request
       * that died after making the grant finds the same donation */
      donation_id: string | null;
      /** what an earlier attempt of this payment chose with its processor */
      provider_state: IPartnerProviderState | null;
    }
  | { kind: "replay"; answer: IPartnerPaymentAnswer }
  | { kind: "refused"; response: Response };

/** takes the gift id for this request, or says what already holds it. the row
 * is written before any session exists, so two requests for one gift can't
 * both make one */
async function claim(
  db: Db,
  npo_id: number,
  req: PaymentRequest,
  fingerprint: string,
  idem: string | null,
  again = false
): Promise<Claim> {
  const attribution: IPartnerAttribution = {
    form: req.form,
    ...(req.campaign && { campaign: req.campaign }),
    ...(req.program && { program: req.program }),
    ...(req.tribute && { tribute: req.tribute }),
    contribution_offered: req.contribution_offered,
    deployment_origin: req.deployment_origin,
    ...(req.page_origin && { page_origin: req.page_origin }),
  };
  let mine:
    | {
        claim_id: string;
        donation_id: string | null;
        provider_state: IPartnerProviderState | null;
      }
    | undefined;
  try {
    [mine] = await db
      .insert(partner_payments)
      .values({
        npo_id,
        gift_id: req.gift_id,
        fingerprint,
        method: req.method,
        currency: req.currency,
        amount: req.amount,
        attribution,
        contribution_row: req.contribution_offered,
        gift_url: req.gift_url,
        claim_id: crypto.randomUUID(),
        // minted here so a retry of a request that died finds its own
        // donation and processor objects
        donation_id: crypto.randomUUID(),
        authorized_session_id:
          req.method === "daf" ? req.authorized_session_id : undefined,
        idempotency_key: idem,
      })
      // the primary key only: any other conflict is not a repeat
      .onConflictDoNothing({
        target: [partner_payments.npo_id, partner_payments.gift_id],
      })
      .returning({
        claim_id: partner_payments.claim_id,
        donation_id: partner_payments.donation_id,
        provider_state: partner_payments.provider_state,
      });
  } catch (err) {
    // the key was taken between the caller's check and this insert. the same
    // request racing itself lands here too: once more, so its winner's row
    // answers it through the gift id; another gift's key stays a conflict
    if (is_unique_violation(err, "partner_payments_idempotency_key_idx")) {
      if (!again) return claim(db, npo_id, req, fingerprint, idem, true);
      return { kind: "refused", response: key_conflict() };
    }
    if (!is_unique_violation(err, "partner_payments_session_id_idx")) throw err;
    // the same request racing itself also lands here: once more, so its
    // winner's row answers it, before the authorization is called used
    if (!again) return claim(db, npo_id, req, fingerprint, idem, true);
    // a payment that isn't recorded yet may have made no grant at all (its
    // request failed or is still running). once its claim is stale the
    // authorization passes to this gift, which finds the grant if there is one
    // and keeps the donation the first attempt wrote
    const moved = await takeover_by_session(db, npo_id, req, fingerprint);
    if (moved) return moved;
    return {
      kind: "refused",
      response: problem("invalid_request", {
        errors: [
          {
            path: "authorized_session_id",
            message: "This authorization already made a payment.",
          },
        ],
      }),
    };
  }
  if (mine) return { kind: "mine", ...mine };

  const [held] = await db
    .select({
      fingerprint: partner_payments.fingerprint,
      attribution: partner_payments.attribution,
      response: partner_payments.response,
    })
    .from(partner_payments)
    .where(
      and(
        eq(partner_payments.npo_id, npo_id),
        eq(partner_payments.gift_id, req.gift_id)
      )
    );
  // released between the insert and this read: the caller goes again, once
  if (!held) {
    if (!again) return claim(db, npo_id, req, fingerprint, idem, true);
    return {
      kind: "refused",
      response: still_being_made(),
    };
  }
  if (held.fingerprint !== fingerprint || !same_choice(held, req)) {
    return {
      kind: "refused",
      response: problem("idempotency_conflict", { detail: GIFT_ID_REUSED }),
    };
  }
  if (held.response) return { kind: "replay", answer: held.response };

  // the same request, still being made, or its maker died. a stale claim is
  // taken over by one request only: the update names the claim it saw
  const [taken] = await db
    .update(partner_payments)
    .set({ claimed_at: sql`now()`, claim_id: crypto.randomUUID() })
    .where(
      and(
        eq(partner_payments.npo_id, npo_id),
        eq(partner_payments.gift_id, req.gift_id),
        isNull(partner_payments.response),
        lt(
          partner_payments.claimed_at,
          sql`now() - make_interval(secs => ${CLAIM_STALE_MS / 1000})`
        )
      )
    )
    .returning({
      claim_id: partner_payments.claim_id,
      donation_id: partner_payments.donation_id,
      provider_state: partner_payments.provider_state,
    });
  if (taken) return { kind: "mine", ...taken };
  return {
    kind: "refused",
    response: still_being_made(),
  };
}

/** the authorization's stale, unrecorded holder (any gift id of this
 * nonprofit) becomes this gift: one statement, so one request wins. null when
 * the holder is recorded, or still young (the site is told to wait) */
async function takeover_by_session(
  db: Db,
  npo_id: number,
  req: PaymentRequest,
  fingerprint: string
): Promise<Claim | null> {
  const session = req.authorized_session_id ?? "";
  const [holder] = await db
    .select({
      response: partner_payments.response,
      fingerprint: partner_payments.fingerprint,
      attribution: partner_payments.attribution,
    })
    .from(partner_payments)
    .where(
      and(
        eq(partner_payments.npo_id, npo_id),
        eq(partner_payments.authorized_session_id, session)
      )
    );
  if (!holder || holder.response) return null;
  // the grant, and the donation row written for it, are the first gift's: a
  // gift that differs in amount, donor or method can't inherit them
  if (holder.fingerprint !== fingerprint || !same_choice(holder, req)) {
    return {
      kind: "refused",
      response: problem("idempotency_conflict", {
        detail:
          "This authorization was used with a different amount, donor, method or contribution choice.",
      }),
    };
  }
  try {
    const [taken] = await db
      .update(partner_payments)
      .set({
        gift_id: req.gift_id,
        fingerprint,
        method: req.method,
        currency: req.currency,
        amount: req.amount,
        gift_url: req.gift_url ?? null,
        claimed_at: sql`now()`,
        claim_id: crypto.randomUUID(),
      })
      .where(
        and(
          eq(partner_payments.npo_id, npo_id),
          eq(partner_payments.authorized_session_id, session),
          eq(partner_payments.fingerprint, fingerprint),
          isNull(partner_payments.response),
          lt(
            partner_payments.claimed_at,
            sql`now() - make_interval(secs => ${CLAIM_STALE_MS / 1000})`
          )
        )
      )
      .returning({
        claim_id: partner_payments.claim_id,
        donation_id: partner_payments.donation_id,
        provider_state: partner_payments.provider_state,
      });
    if (taken) return { kind: "mine", ...taken };
  } catch (err) {
    // the new gift id is already a row of its own
    if (!is_unique_violation(err, "partner_payments_npo_id_gift_id_pk")) {
      throw err;
    }
    return {
      kind: "refused",
      response: problem("idempotency_conflict", {
        detail: "This gift_id was already used with a different request.",
      }),
    };
  }
  return { kind: "refused", response: still_being_made() };
}

/** gives the gift id back, if this request still holds it. `donation_id` is
 * the unpaid row its failed session leaves: closed in the same transaction, so
 * a request that lost its claim never fails the row its successor is using */
const release = (
  db: Db,
  npo_id: number,
  gift_id: string,
  claim_id: string,
  donation_id?: string | null
) =>
  db.transaction(async (tx) => {
    const [gone] = await tx
      .delete(partner_payments)
      .where(
        and(
          eq(partner_payments.npo_id, npo_id),
          eq(partner_payments.gift_id, gift_id),
          eq(partner_payments.claim_id, claim_id),
          isNull(partner_payments.response)
        )
      )
      .returning({ gift_id: partner_payments.gift_id });
    if (gone && donation_id) {
      await tx
        .update(donations)
        .set({ status: "failed" })
        .where(
          and(
            eq(donations.id, donation_id),
            inArray(donations.status, ["created", "intent"])
          )
        );
    }
  });

/** `POST /payments`: the same checks checkout runs, against the key's own
 * nonprofit, then one session on Better Giving's account for the method. a
 * request the checks refuse leaves no claim, so the gift id stays free */
export const create_payment = (
  db: Db,
  npo_id: number,
  input: PaymentRequest,
  idem: string | null = null
): Promise<Response> => create_gift(db, npo_id, input, idem);

/** `POST /recurring`: a payment's checks, plus the interval readiness offers
 * the method at, then the processor's subscription setup for the interval.
 * the plan's donation is the subscription's order */
export const create_recurring = (
  db: Db,
  npo_id: number,
  { interval, donor_page_url, ...input }: RecurringRequest,
  idem: string | null = null
): Promise<Response> =>
  create_gift(db, npo_id, input, idem, { interval, donor_page_url });

const MAX_IDEMPOTENCY_KEY_LEN = 255;

/** the request's `Idempotency-Key`: null when it sent none, a 400 when the
 * one it sent is empty or too long */
export function idempotency_key_of(request: Request): string | null | Response {
  const key = request.headers.get("idempotency-key");
  if (key === null) return null;
  if (key.length === 0 || key.length > MAX_IDEMPOTENCY_KEY_LEN) {
    return problem("invalid_request", {
      errors: [
        {
          path: "Idempotency-Key",
          message: `Must be 1 to ${MAX_IDEMPOTENCY_KEY_LEN} characters.`,
        },
      ],
    });
  }
  return key;
}

const not_accepting = () =>
  problem("unsupported", {
    detail: "This nonprofit isn't accepting donations right now.",
  });

const key_conflict = () =>
  problem("idempotency_conflict", {
    detail:
      "This Idempotency-Key was already used for a different request. Send a new key for a new request.",
  });

async function create_gift(
  db: Db,
  npo_id: number,
  input: PaymentRequest,
  idem: string | null,
  plan?: Plan
): Promise<Response> {
  const req = { ...input, currency: input.currency.toUpperCase() };
  const method = req.method;

  // a repeat of a payment already made is answered from the record, ahead of
  // checks the nonprofit's settings may have changed since
  const fingerprint = fingerprint_of(req, plan);

  // a key is one request for good: under it, another gift_id is a conflict as
  // another body is, and the same gift_id goes on to be answered by its row.
  // a replaced payment's row keeps the key, so it stays the gift's through the
  // replace, and a claim of a gift whose key is held takes no key of its own
  let claim_key = idem;
  if (idem !== null) {
    const [keyed] = await db
      .select({
        gift_id: partner_payments.gift_id,
        fingerprint: partner_payments.fingerprint,
        attribution: partner_payments.attribution,
        donation_id: partner_payments.donation_id,
        superseded_at: partner_payments.superseded_at,
      })
      .from(partner_payments)
      .where(
        and(
          eq(partner_payments.npo_id, npo_id),
          eq(partner_payments.idempotency_key, idem)
        )
      );
    const keyed_gift =
      keyed?.superseded_at && keyed.donation_id
        ? keyed.gift_id.slice(0, -`${SUPERSEDED}${keyed.donation_id}`.length)
        : keyed?.gift_id;
    if (
      keyed &&
      (keyed_gift !== req.gift_id ||
        keyed.fingerprint !== fingerprint ||
        !same_choice(keyed, req))
    ) {
      return key_conflict();
    }
    if (keyed) claim_key = null;
  }
  const [held] = await db
    .select({
      fingerprint: partner_payments.fingerprint,
      attribution: partner_payments.attribution,
      response: partner_payments.response,
      created_at: partner_payments.created_at,
    })
    .from(partner_payments)
    .where(
      and(
        eq(partner_payments.npo_id, npo_id),
        eq(partner_payments.gift_id, req.gift_id)
      )
    );
  // a gift id already used for another request is a conflict whatever the
  // nonprofit's settings say now, so it is answered before any of them is read
  if (held && (held.fingerprint !== fingerprint || !same_choice(held, req))) {
    return problem("idempotency_conflict", { detail: GIFT_ID_REUSED });
  }
  let voided: IPartnerPaymentAnswer | null = null;
  if (held?.response) {
    // a recurring gift's answer names no order
    if (plan || !(await order_closed(db, held.response, held.created_at))) {
      return send(db, npo_id, held.response);
    }
    voided = held.response;
  }

  // limited per donor address as well as per key, after a repeat is answered
  // free, and per nonprofit so one site's donors can't lock out another's
  // a site that sends no `donor_ip` is limited per donor email instead, so
  // omitting it never skips the limit
  const limited = await charge_donor(
    db,
    npo_id,
    req.donor_ip
      ? `ip:${req.donor_ip}`
      : `email:${req.donor.email.toLowerCase()}`
  );
  if (limited) return limited;

  const ready = await readiness(db, npo_id);
  const terms = ready.currency_options.find((c) => c.code === req.currency);
  if (!terms) {
    return problem("unsupported", {
      detail: `${req.currency} is not accepted.`,
    });
  }
  const limits = terms.methods[method];
  if (!limits) {
    return problem("unsupported", {
      detail: `${method} does not take ${req.currency}.`,
    });
  }
  const largest =
    (plan && limits.max_recurring_total_minor) ?? limits.max_total_minor;
  if (largest !== undefined && whole_of(req.amount) > largest) {
    return problem("above_maximum", {
      detail: `${method} takes at most ${to_major(largest, req.currency)} ${req.currency}${plan ? " at a time on a recurring gift" : ""}.`,
    });
  }
  if (!ready.rails[method].offered) {
    return problem("unsupported", {
      detail: `${method} is not offered for this nonprofit.`,
    });
  }
  if (plan && !ready.intervals[method].includes(plan.interval)) {
    return problem("unsupported", {
      detail: `${method} is not offered ${plan.interval} for this nonprofit.`,
    });
  }
  // the form's record decides whether a contribution can exist at all
  if (!req.contribution_offered && req.amount.contribution > 0) {
    return problem("invalid_request", {
      errors: [
        {
          path: "amount.contribution",
          message: "The form did not offer a contribution.",
        },
      ],
    });
  }
  if (req.gift_url && !(await on_own_site(db, npo_id, req.gift_url))) {
    return problem("invalid_request", {
      errors: [
        {
          path: "gift_url",
          message: "Must be on this nonprofit's own hosted site.",
        },
      ],
    });
  }
  if (is_pledge_method(method)) {
    return create_pledge(db, npo_id, { ...req, method }, fingerprint, {
      key: claim_key,
      held: held?.attribution,
    });
  }
  if (method === "daf" && !req.authorized_session_id) {
    return problem("invalid_request", {
      errors: [
        {
          path: "authorized_session_id",
          message: "Required for a DAF payment.",
        },
      ],
    });
  }

  if (method === "crypto") {
    if (!req.coin) {
      return problem("invalid_request", {
        errors: [{ path: "coin", message: "Required for a crypto payment." }],
      });
    }
    if (!ready.coins.some((c) => c.coin === req.coin)) {
      return problem("coin_not_accepted", {
        detail: `${req.coin} is not accepted.`,
      });
    }
  }

  const via: Ctx["via"] = method === "crypto" ? "crypto" : VIA[method];
  const wrong_currency = currency_refusal(via, req.currency);
  if (wrong_currency) return refusal_response(wrong_currency, req.currency);

  const to = await to_fn(npo_id, { open_at: new Date() });
  if (!to) return not_accepting();

  // the campaign and program the donation row carries, so settlement credits
  // them. resolved before any claim, so a refusal leaves the gift id free. a
  // held claim that is not being replaced is a recovery, and keeps the
  // campaign it was made under even if that has closed since. the fingerprint
  // leaves the campaign out, so a repeat naming another one is not a recovery
  const recovering =
    !!held && !voided && held.attribution.campaign?.id === req.campaign?.id;
  const credit = await credit_of(npo_id, req, recovering);
  if (credit instanceof Response) return credit;

  // the order the repeat names can no longer be paid: the gift id gets a new
  // one, and the old donation is closed, after every check above has passed so
  // a refusal leaves the old payment as it was
  if (voided) {
    // the close happens only if the donation is still unpaid: one paid
    // meanwhile keeps its answer. one already closed — by a racing repeat, or
    // by the webhook finding the approved order dead or its capture refused or
    // denied — was told to the site when it closed, and only its gift id is
    // released here
    let expired_msgs: IMsg[] = [];
    const closed = await db.transaction(async (tx) => {
      const [expired] = await tx
        .update(donations)
        .set({ status: "expired" })
        .where(
          and(
            eq(donations.id, voided.id),
            inArray(donations.status, ["created", "intent"])
          )
        )
        .returning({ id: donations.id });
      if (!expired) {
        const [now] = await tx
          .select({ status: donations.status })
          .from(donations)
          .where(eq(donations.id, voided.id));
        if (now?.status !== "expired" && now?.status !== "failed") return false;
      }
      // the row stays, under a gift id of its own, so the old payment id still
      // reads (as cancelled, or failed) and a failure after this loses nothing.
      // a racing repeat that renamed it first leaves nothing to match
      await tx
        .update(partner_payments)
        .set({
          gift_id: `${req.gift_id}${SUPERSEDED}${voided.id}`,
          superseded_at: sql`now()`,
        })
        .where(
          and(
            eq(partner_payments.npo_id, npo_id),
            eq(partner_payments.gift_id, req.gift_id),
            eq(partner_payments.donation_id, voided.id)
          )
        );
      if (!expired) return true;
      // the site holds this payment id: it is told the order is gone
      expired_msgs = await emit_payment_event(tx, {
        donation_id: voided.id,
        type: "payment.expired",
        reason: "order_voided",
      });
      return true;
    });
    await push_events(expired_msgs);
    if (closed === false) return send(db, npo_id, voided);
  }

  const claimed = await claim(db, npo_id, req, fingerprint, claim_key);
  if (claimed.kind === "replay") return send(db, npo_id, claimed.answer);
  if (claimed.kind === "refused") return claimed.response;
  const hold = claimed;

  const donor = to_donor(req.donor);
  let customer_id = hold.provider_state?.customer_id;
  const keep_state = async (state: IPartnerProviderState) => {
    customer_id = state.customer_id ?? customer_id;
    await db
      .update(partner_payments)
      .set({ provider_state: state })
      .where(
        and(
          eq(partner_payments.npo_id, npo_id),
          eq(partner_payments.gift_id, req.gift_id),
          eq(partner_payments.claim_id, hold.claim_id)
        )
      );
  };
  const ctx: Ctx = {
    to,
    from: to_from(donor),
    donor,
    via,
    via_extra: method === "venmo" ? "venmo" : (req.authorized_session_id ?? ""),
    ...(hold.donation_id && { don_id: hold.donation_id }),
    ...(via === "chariot" &&
      req.tribute && { tribute: to_ctx_tribute(req.tribute) }),
    // the partner's intents take cards only: the wallets are cards, and the
    // other payment methods readiness would refuse must not confirm
    ...(via === "card" && { card_only: true }),
    ...(via === "card" || via === "bank"
      ? {
          provider_state: hold.provider_state ?? undefined,
          on_provider_state: keep_state,
        }
      : {}),
    intent: {
      amount: to_checkout_amount(req.amount, req.currency),
      currency: req.currency,
      source: "partner-api",
      frequency: plan ? FREQUENCY[plan.interval] : "one-time",
      ...credit,
    },
  };

  let answer: IPartnerPaymentAnswer;
  if (via === "crypto") {
    // a retry after a lost answer finds the deposit its first attempt kept
    const made = await crypto_create(
      db,
      { ...ctx, don_id: hold.donation_id ?? crypto.randomUUID() },
      {
        coin: req.coin ?? "",
        amount: req.amount,
        kept: hold.provider_state?.deposit,
        keep: (deposit) => keep_state({ ...hold.provider_state, deposit }),
      }
    );
    if (made.kind === "refused") {
      await release(db, npo_id, req.gift_id, hold.claim_id, hold.donation_id);
      return made.response;
    }
    answer = made.answer;
  } else {
    let made: Refusal | IntentResult;
    try {
      made =
        via === "chariot"
          ? await chariot_create(ctx)
          : via === "paypal"
            ? await paypal_create(ctx)
            : await stripe_create(ctx);
    } catch (err) {
      // an error that may have left a made object (a grant, an order, an intent)
      // keeps the claim, so a retry after the stale window takes it over under
      // the same minted id and keys and finds that object. a definite refusal
      // gives the gift id back and closes its unpaid row. an error that isn't a
      // processor's is unknown on the DAF rail (a grant may exist) and released
      // elsewhere
      const failure = provider_failure(err);
      const keep = failure ? failure.keep_claim : via === "chariot";
      if (!keep) {
        await release(
          db,
          npo_id,
          req.gift_id,
          hold.claim_id,
          hold.donation_id
        ).catch((e) => report_error(e, { where: "partner release" }));
      }
      if (failure) return failure.response;
      throw err;
    }
    if (is_refusal(made)) {
      await release(db, npo_id, req.gift_id, hold.claim_id, hold.donation_id);
      return refusal_response(made, req.currency);
    }
    answer = answer_of(via, made);
  }

  // the tribute notice goes out with the receipt, from the donation's tribute
  // row, as it does for a checkout gift. a DAF gift's is written with its row,
  // ahead of the grant, which can settle before this point
  if (req.tribute && via !== "chariot") {
    await write_tribute(db, answer.id, req.tribute);
  }
  // the intent route records the grant it made as the row's `via_extra`
  const [granted] =
    via === "chariot"
      ? await db
          .select({ via_extra: donations.via_extra })
          .from(donations)
          .where(eq(donations.id, answer.id))
      : [];
  const order_id = answer.id;
  if (plan) {
    answer = {
      id: recurring_id_of(order_id),
      // paypal makes no customer before the donor approves: its subscription
      // is what names the donor's billing there
      customer_id:
        answer.client.provider === "paypal"
          ? answer.client.token
          : (customer_id ?? ""),
      state: "pending",
      started_at: new Date().toISOString(),
      client: answer.client,
    };
  }
  const recorded_answer = answer;
  let recorded: unknown[];
  try {
    recorded = await db.transaction(async (tx) => {
      const rows = await tx
        .update(partner_payments)
        .set({
          donation_id: order_id,
          response: recorded_answer,
          ...(plan && { recurring_id: recorded_answer.id }),
          ...(granted?.via_extra && { grant_id: granted.via_extra }),
        })
        .where(
          and(
            eq(partner_payments.npo_id, npo_id),
            eq(partner_payments.gift_id, req.gift_id),
            eq(partner_payments.claim_id, hold.claim_id),
            isNull(partner_payments.response)
          )
        )
        .returning({ gift_id: partner_payments.gift_id });
      if (plan && rows.length > 0) {
        await tx.insert(partner_recurring).values({
          id: recorded_answer.id,
          npo_id,
          gift_id: req.gift_id,
          order_id,
          interval: plan.interval,
          donor_page_url: plan.donor_page_url,
          customer_id: recorded_answer.customer_id ?? "",
          started_at: recorded_answer.started_at,
        });
      }
      return rows;
    });
  } catch (err) {
    if (!is_unique_violation(err, "partner_payments_grant_id_idx")) throw err;
    // a second gift on an authorization that already made a payment: its
    // grant settles the first. the row just made can never be paid
    await db
      .update(donations)
      .set({ status: "failed" })
      .where(eq(donations.id, answer.id));
    await release(db, npo_id, req.gift_id, hold.claim_id);
    return problem("invalid_request", {
      errors: [
        {
          path: "authorized_session_id",
          message: "This authorization already made a payment.",
        },
      ],
    });
  }
  // the claim went to a later request while this one ran: its row is its own,
  // and this session is never recorded
  if (recorded.length === 0) {
    return still_being_made();
  }
  return send(db, npo_id, answer);
}

/** a pledge's donation and its answer, written in one transaction. no processor
 * is asked, so a request that dies here leaves only its claim, which the same
 * request takes over once it is stale */
async function create_pledge(
  db: Db,
  npo_id: number,
  req: PaymentRequest & { method: PledgeMethod },
  fingerprint: string,
  gift: {
    /** the `Idempotency-Key` to claim under */
    key: string | null;
    /** what a claim that never answered was made with */
    held: IPartnerAttribution | undefined;
  }
): Promise<Response> {
  const refusal = pledge_refusal(req);
  if (refusal) return problem("invalid_request", { errors: [refusal] });
  const to = await to_fn(npo_id);
  if (!to) return not_accepting();
  const credit = await credit_of(
    npo_id,
    req,
    !!gift.held && gift.held.campaign?.id === req.campaign?.id
  );
  if (credit instanceof Response) return credit;

  const claimed = await claim(db, npo_id, req, fingerprint, gift.key);
  if (claimed.kind === "replay") return send(db, npo_id, claimed.answer);
  if (claimed.kind === "refused") return claimed.response;

  const id = claimed.donation_id ?? crypto.randomUUID();
  const pledge = to_pledge(
    req,
    (credit.campaign_id && req.campaign?.name) || to.to_name
  );
  const answer: IPartnerPaymentAnswer = {
    id,
    client: { provider: "pledge", token: id },
    pledge,
  };
  const mine = and(
    eq(partner_payments.npo_id, npo_id),
    eq(partner_payments.gift_id, req.gift_id),
    eq(partner_payments.claim_id, claimed.claim_id)
  );
  const now = new Date().toISOString();
  const recorded = await db.transaction(async (tx) => {
    const [held] = await tx
      .select({ gift_id: partner_payments.gift_id })
      .from(partner_payments)
      .where(mine)
      .for("update");
    if (!held) return false;
    await donation_put(tx, {
      id,
      status: "intent",
      via: PLEDGE_VIA[req.method],
      via_extra: pledge.reference,
      upusd: 1,
      created_at: now,
      updated_at: now,
      amount: to_checkout_amount(req.amount, req.currency),
      currency: req.currency,
      source: "partner-api",
      frequency: "one-time",
      ...to,
      ...to_from(to_donor(req.donor)),
      ...credit,
    });
    if (req.tribute) await write_tribute(tx, id, req.tribute);
    await tx
      .update(partner_payments)
      .set({ donation_id: id, response: answer })
      .where(mine);
    return true;
  });
  if (!recorded) return still_being_made();
  return send(db, npo_id, answer);
}

/** whether `gift_url` is on the nonprofit's own hosted site. the site's state is
 * left out: one whose repair failed can still be taking gifts */
async function on_own_site(
  db: Db,
  npo_id: number,
  gift_url: string
): Promise<boolean> {
  const [site] = await db
    .select({ label: hosted_sites.label })
    .from(hosted_sites)
    .where(eq(hosted_sites.npo_id, npo_id));
  return !!site && new URL(gift_url).host === site_host(site.label);
}

/** the campaign and program a request names, as the donation row holds them,
 * judged as checkout judges them: a campaign or program of another nonprofit
 * is dropped and the gift goes through unattributed, a campaign of this one
 * that is not taking gifts is refused unless the gift is `recovering` a held
 * claim, and a campaign's own program wins */
async function credit_of(
  npo_id: number,
  req: PaymentRequest,
  recovering: boolean
): Promise<Pick<Ctx["intent"], "campaign_id" | "program"> | Response> {
  let campaign_id: string | undefined;
  let program: { id: string; name: string } | undefined;
  if (req.campaign) {
    const campaign = await campaign_by_id(req.campaign.id);
    if (campaign && campaign.owner_npo_id === npo_id) {
      if (!recovering && !campaign_accepts(campaign, new Date())) {
        return problem("unsupported", {
          detail: "This campaign isn't accepting donations right now.",
        });
      }
      campaign_id = campaign.id;
      program = campaign.program_id
        ? { id: campaign.program_id, name: campaign.program_name ?? "" }
        : undefined;
    }
  }
  if (!campaign_id && req.program) {
    const owned = await npo_program_get(req.program.id, npo_id);
    if (owned) program = { id: owned.id, name: owned.title };
  }
  return {
    ...(campaign_id && { campaign_id }),
    ...(program && { program }),
  };
}

const to_ctx_tribute = (
  t: NonNullable<PaymentRequest["tribute"]>
): NonNullable<Ctx["tribute"]> => ({
  full_name: t.honoree,
  ...(t.notify && {
    notif: {
      to_email: t.notify.email,
      to_fullname: t.notify.name,
      from_msg: t.notify.message ?? "",
    },
  }),
});

async function write_tribute(
  db: DbOrTx,
  donation_id: string,
  tribute: NonNullable<PaymentRequest["tribute"]>
) {
  await donation_tribute_upsert(db, {
    donation_id,
    name: tribute.honoree,
    notif_email: tribute.notify?.email ?? null,
    notif_fullname: tribute.notify?.name ?? null,
    notif_msg: tribute.notify?.message || null,
  });
}

function is_unknown_outcome(err: unknown): boolean {
  if (err instanceof SyntaxError) return true;
  if (
    err instanceof TypeError &&
    /fetch failed|terminated/i.test(err.message)
  ) {
    return true;
  }
  const cause =
    err instanceof Error
      ? (err.cause as { code?: string } | undefined)
      : undefined;
  return (
    cause?.code !== undefined &&
    /^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|ENOTFOUND|EAI_AGAIN|UND_ERR_)/.test(
      cause.code
    )
  );
}

/** what a processor's own failure becomes: 503 where trying again can help (a
 * timeout, a 5xx, a rate limit, a request still being made), 502 where it
 * refused, which is also ours to look at (a key, a permission, our own
 * params). `keep_claim` is true when the outcome may be a made object, so a
 * retry must find it under the same ids. null: not a processor's error */
function provider_failure(
  err: unknown
): { response: Response; keep_claim: boolean } | null {
  const retry = (detail: string) => ({
    response: provider_error(503, detail, RETRY_AFTER_S),
    keep_claim: true,
  });
  const refused = (who: string) => {
    report_error(err, { where: "partner", provider: who });
    return {
      response: provider_error(502, `${who} refused this request.`),
      keep_claim: false,
    };
  };
  if (err instanceof ChariotError) {
    return err.http_status === 409 ||
      err.http_status === 429 ||
      err.http_status >= 500
      ? retry(
          "The DAF provider is still working on this authorization. Retry the same request."
        )
      : refused("The DAF provider");
  }
  if (err instanceof PayPalApiError) {
    return err.http_status === 429 || err.http_status >= 500
      ? retry("PayPal is not answering. Retry the same request.")
      : refused("PayPal");
  }
  if (err instanceof Stripe.errors.StripeError) {
    const t = err.type;
    // stripe stores a 5xx under the idempotency key and replays it for a day,
    // so a retry under the same key would answer the same failure. the claim
    // is released: the retry gets a new payment id and new keys, at worst
    // leaving an unused intent or customer. only a real 5xx: the SDK also
    // raises this class for a 409 (the key is in use by a request still
    // running) and for an unreadable body, where the request may have run, so
    // those keep the claim and its keys, as do a dropped connection (which can
    // come after stripe processed the request) and a rate limit
    if (t === "StripeAPIError" && (err.statusCode ?? 0) >= 500) {
      return {
        response: provider_error(
          503,
          "Stripe could not complete this request. Retry the same request.",
          SHORT_RETRY_AFTER_S
        ),
        keep_claim: false,
      };
    }
    return t === "StripeAPIError" ||
      t === "StripeConnectionError" ||
      t === "StripeRateLimitError"
      ? retry("Stripe is not answering. Retry the same request.")
      : // a key reused with other params is ours to fix, not Stripe's to retry
        refused("Stripe");
  }
  if (
    err instanceof Error &&
    (err.name === "TimeoutError" || err.name === "AbortError")
  ) {
    return retry("The payment provider timed out. Retry the same request.");
  }
  // a dropped connection or a reply that can't be read (fetch's `TypeError`,
  // a `SyntaxError` from the body): the request may have run, so the claim
  // stays and a retry finds the same order or grant under the same ids
  if (is_unknown_outcome(err)) {
    // a lasting cause (a wrong api host, a tls failure) would loop here with
    // every request answered 503, so each is reported, as a degradation: the
    // caller is answered to retry, and an outage shows as a rate, not as one
    // of our bugs
    report_degraded(err, { where: "partner", provider: "lost answer" });
    return retry(
      "The payment provider's answer was lost. Retry the same request."
    );
  }
  return null;
}

/** one charge against the donor's bucket (`ip:` address or `email:` fallback),
 * null when it had room. the address keeps its original key, so buckets
 * already counting are unchanged */
async function charge_donor(
  db: Db,
  npo_id: number,
  donor: string
): Promise<Response | null> {
  const r = await limit_shared(
    donor.startsWith("ip:")
      ? `partner:donor_ip:${npo_id}:${sha256(donor.slice(3))}`
      : `partner:donor_email:${npo_id}:${sha256(donor.slice(6))}`,
    DONOR_IP_QUOTA,
    db
  );
  return r.ok ? null : rate_limited(r.retry_after_s);
}

/** `GET /payments/{id}`: what the nonprofit's own payment holds now. a read of
 * our rows only: a capture is the processor event's, never this call's */
export async function read_payment(
  db: Db,
  npo_id: number,
  id: string
): Promise<Response> {
  const body = await payment_of(db, npo_id, id);
  if (!body) return problem("not_found");
  return resp.json(body, 200, { "cache-control": "no-store" });
}

/** paypal's statuses for an order the donor hasn't approved or a void order */
const UNAPPROVED_ORDER = new Set<string | undefined>([
  "CREATED",
  "PAYER_ACTION_REQUIRED",
  "VOIDED",
]);

/** paypal's statuses for a subscription paypal hasn't started yet: under
 * `SUBSCRIBE_NOW`, one left in `APPROVED` refuses `/activate` (422) and
 * bills nothing until paypal moves it to `ACTIVE` */
const UNAPPROVED_SUBSCRIPTION = new Set<string | undefined>([
  "APPROVAL_PENDING",
  "APPROVED",
]);

/** paypal's statuses for a capture that took nothing */
const REFUSED_CAPTURE = new Set<string | undefined>(["DECLINED", "FAILED"]);

/** `GET /paypal-approvals/{token}`: whether the donor approved the order, or
 * paypal started the subscription, that `token` names, or paypal refused or
 * denied the approved order's capture. it captures nothing. the site offers its
 * form again on `unapproved` and `declined`, so neither is said without
 * paypal's own copy of the order or subscription: a lookup that fails is a
 * 503 */
export async function read_paypal_approval(
  db: Db,
  npo_id: number,
  token: string
): Promise<Response> {
  // a recurring gift's later collections keep its token, a row each. no index
  // serves the token: the primary key narrows the read to one nonprofit's rows
  const rows = await db
    .select({
      recurring_id: partner_payments.recurring_id,
      status: donations.status,
      settled: ever_settled,
    })
    .from(partner_payments)
    .innerJoin(donations, eq(donations.id, partner_payments.donation_id))
    .where(
      and(
        eq(partner_payments.npo_id, npo_id),
        inArray(partner_payments.method, ["paypal", "venmo"]),
        sql`${partner_payments.response} -> 'client' ->> 'token' = ${token}`
      )
    );
  const [gift] = rows;
  if (!gift) return problem("not_found");
  const answer = (state: "approved" | "unapproved" | "declined") =>
    resp.json({ state }, 200, { "cache-control": "no-store" });
  if (rows.some((r) => is_paid(r.status, r.settled))) return answer("approved");

  try {
    if (gift.recurring_id) {
      const { status } = await paypal.get_subscription(token);
      return answer(
        UNAPPROVED_SUBSCRIPTION.has(status) ? "unapproved" : "approved"
      );
    }
    const { status, purchase_units } = await paypal.get_order(token);
    if (gift.status === "failed") {
      // a capture paypal has since taken or holds, whose event hasn't settled
      // the gift yet, makes the order `approved`
      const captures = (purchase_units ?? []).flatMap(
        (u) => u.payments?.captures ?? []
      );
      return answer(
        captures.every((c) => REFUSED_CAPTURE.has(c.status))
          ? "declined"
          : "approved"
      );
    }
    return answer(UNAPPROVED_ORDER.has(status) ? "unapproved" : "approved");
  } catch (err) {
    // `provider_failure` reports a refusal, and a lost answer as a degradation;
    // a 429, a 5xx or a timeout it leaves unreported, and the response it
    // builds is not used. null is an error it doesn't know and hasn't
    // reported, such as the Worker runtime's plain `Error` for a dropped
    // connection
    if (!is_gone(err) && !provider_failure(err)) {
      report_error(err, { where: "partner", provider: "PayPal" });
    }
    return provider_error(
      503,
      "PayPal gave no answer on whether the donor approved this gift. Retry the same request.",
      SHORT_RETRY_AFTER_S
    );
  }
}
