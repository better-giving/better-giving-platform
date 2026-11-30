import { type IToken, is_custom, tokens_map } from "@better-giving/crypto";
import { eq } from "drizzle-orm";
import { report_error } from "#/errors/report";
import {
  manual_intent_notice,
  to_row,
} from "#/routes/api.donation-intents/crypto";
import { np_deposit } from "#/routes/api.donation-intents/crypto/np-payment";
import type { Ctx } from "#/routes/api.donation-intents/types";
import { NowpaymentsError, NowpaymentsNotPayableError } from "@/nowpayments";
import { donation_quote } from "@/nowpayments/min";
import { deposit_addr, is_deposit_chain } from "../deposit-addr";
import { base_url } from "../env";
import { coingecko } from "../kit/coingecko";
import { np } from "../kit/nowpayments";
import type { Db } from "../pg/db";
import { donation_put } from "../pg/queries/donation";
import { donations } from "../pg/schema/donation";
import type {
  IPartnerAmount,
  IPartnerPaymentAnswer,
  IPartnerProviderState,
} from "../pg/schema/partner";
import { coin_str, decimal_str } from "./payment-read";
import { below_minimum, problem, provider_error } from "./problem";

type Deposit = NonNullable<IPartnerProviderState["deposit"]>;

/** how long a custom token's deposit is watched: checkout sets no window of
 * its own for one */
export const CUSTOM_WATCH_MS = 7 * 24 * 60 * 60 * 1000;

/** nowpayments' watch on a floating-rate payment's address (its `expired`
 * status: "in the 7 days time window"); np_deposit sets no fixed rate */
const NP_FLOATING_WATCH_MS = 7 * 24 * 60 * 60 * 1000;

/** until nowpayments stops watching the address. never
 * `expiration_estimate_date`: that is the rate estimate's expiry. the docs
 * type `valid_until` only as a string, so one that isn't a date falls back to
 * the floating window rather than throwing after the payment exists */
const np_watched_until = (p: { valid_until?: string; created_at: string }) => {
  const until = Date.parse(p.valid_until ?? "");
  return new Date(
    Number.isNaN(until)
      ? (Date.parse(p.created_at) || Date.now()) + NP_FLOATING_WATCH_MS
      : until
  );
};

/** checkout's floor for a custom token, which has no pair minimum */
const CUSTOM_MIN_USD = 1;

const RETRY_AFTER_S = 5;

export type CryptoMade =
  | { kind: "made"; answer: IPartnerPaymentAnswer }
  /** refused before any deposit was kept: the claim is released */
  | { kind: "refused"; response: Response };

const total_of = (a: IPartnerAmount) =>
  a.gift + a.gift_fee_cover + a.contribution + a.contribution_fee_cover;

/** the share of the coin that is the gift and its cover, the site's figure */
const gift_coin = (coin_amount: number, a: IPartnerAmount) =>
  coin_str((coin_amount * (a.gift + a.gift_fee_cover)) / total_of(a));

const refused = (response: Response): CryptoMade => ({
  kind: "refused",
  response,
});

/** ops hear of a refused key at once: every crypto gift fails until it's fixed */
async function alert_key_refused(err: NowpaymentsError, order_id: string) {
  try {
    const { fiat_monitor } = await import("../kit/slack");
    await fiat_monitor.send_alert({
      type: "ERROR",
      from: "partner-crypto",
      title: "NOWPayments refused Better Giving's api key",
      body: `order ${order_id}: ${err.http_status} on a partner crypto payment. every nowpayments coin is refused until the key or its ip allowlist is fixed`,
    });
  } catch (alert_err) {
    report_error(alert_err, { where: "partner crypto alert", order_id });
  }
}

/** a coin nowpayments won't take now can't be retried into one it will, and
 * a refused key isn't fixed by the partner repeating the request */
async function np_refusal(
  err: unknown,
  order_id: string,
  t: IToken
): Promise<CryptoMade> {
  report_error(err, { where: "partner crypto", order_id, currency: t.code });
  if (
    err instanceof NowpaymentsError &&
    (err.http_status === 401 || err.http_status === 403)
  ) {
    await alert_key_refused(err, order_id);
    return refused(
      provider_error(502, "The crypto processor refused this request.")
    );
  }
  const not_payable =
    err instanceof NowpaymentsNotPayableError ||
    (err instanceof NowpaymentsError &&
      (err.http_status === 400 || err.http_status === 404));
  return refused(
    not_payable
      ? problem("coin_not_accepted", {
          detail: `${t.code} can't be paid right now.`,
        })
      : provider_error(
          503,
          "The crypto processor is not answering. Retry the same request.",
          RETRY_AFTER_S
        )
  );
}

async function np_made(
  ctx: Ctx & { don_id: string },
  t: IToken,
  amount: IPartnerAmount
): Promise<Deposit | CryptoMade> {
  const usd = total_of(amount) / 100;
  try {
    const q = await donation_quote(np, t.code);
    // the pair floor plus the spread, at the price nowpayments converts at
    const min_minor = Math.ceil(q.min * q.price_usdpu * 100);
    if (total_of(amount) < min_minor) return refused(below_minimum(min_minor));

    const p = await np_deposit({
      order_id: ctx.don_id,
      description: ctx.to.to_name,
      price_usd: usd,
      pay_currency: t.code,
      webhook_url: new URL("/api/nowpayments-webhook", base_url).toString(),
    });
    const coin_amount = Number(p.pay_amount);
    // under the pair floor the deposit would land `failed` or `partially_paid`.
    // the request already met `min_minor`, so the minimum named is the one at
    // the conversion nowpayments just made
    if (coin_amount < q.floor) {
      const at_conversion = Math.ceil((total_of(amount) * q.min) / coin_amount);
      return refused(below_minimum(Math.max(min_minor, at_conversion)));
    }
    return {
      address: p.pay_address,
      memo: p.payin_extra_id || null,
      coin: t.code,
      network: t.network,
      // nowpayments' own figure, unsnapped: what the donor sends must not round under it
      coin_amount: decimal_str(coin_amount),
      gift_coin_amount: gift_coin(coin_amount, amount),
      valid_until: np_watched_until(p).toISOString(),
      via_extra: String(p.payment_id),
      usdpu: q.usdpu,
    };
  } catch (err) {
    return np_refusal(err, ctx.don_id, t);
  }
}

/** undefined on any failure, a thrown fetch or a non-json body included */
async function coingecko_usdpu(
  order_id: string,
  t: IToken
): Promise<number | undefined> {
  try {
    const res = await coingecko((x) => {
      x.pathname = "api/v3/simple/price";
      x.searchParams.set("ids", t.cg_id);
      x.searchParams.set("vs_currencies", "usd");
      return x;
    });
    if (!res.ok) return undefined;
    const usd = (await res.json())?.[t.cg_id]?.usd;
    return typeof usd === "number" && usd > 0 ? usd : undefined;
  } catch (err) {
    report_error(err, {
      where: "partner crypto price",
      order_id,
      coin: t.code,
    });
    return undefined;
  }
}

async function custom_made(
  ctx: Ctx & { don_id: string },
  t: IToken,
  amount: IPartnerAmount
): Promise<Deposit | CryptoMade> {
  if (!is_deposit_chain(t.network)) {
    return refused(problem("coin_not_accepted"));
  }
  const usdpu = await coingecko_usdpu(ctx.don_id, t);
  if (!usdpu) {
    return refused(
      provider_error(
        503,
        "The coin's price is not available. Retry the same request.",
        RETRY_AFTER_S
      )
    );
  }
  const min_minor = CUSTOM_MIN_USD * 100;
  if (total_of(amount) < min_minor) return refused(below_minimum(min_minor));
  const coin_amount = total_of(amount) / 100 / usdpu;
  return {
    address: deposit_addr(t.network),
    memo: null,
    coin: t.code,
    network: t.network,
    coin_amount: coin_str(coin_amount),
    gift_coin_amount: gift_coin(coin_amount, amount),
    valid_until: new Date(Date.now() + CUSTOM_WATCH_MS).toISOString(),
    via_extra: ctx.don_id,
    usdpu,
  };
}

/**
 * the deposit for a partner's crypto payment: the one an earlier attempt kept,
 * else a new one, kept through `keep` before anything else is written. then
 * the donation row, in the coin, valued at the quote
 */
export async function crypto_create(
  db: Db,
  ctx: Ctx & { don_id: string },
  a: {
    coin: string;
    amount: IPartnerAmount;
    kept: Deposit | undefined;
    keep: (d: Deposit) => Promise<void>;
  }
): Promise<CryptoMade> {
  const t = tokens_map[a.coin];
  if (!t) return refused(problem("coin_not_accepted"));

  // an address no longer watched takes a deposit that settles nothing. the
  // refusal frees the gift id, so the retry makes a new payment and deposit
  if (a.kept && Date.parse(a.kept.valid_until) <= Date.now()) {
    return refused(
      provider_error(
        503,
        "This payment's deposit lapsed before it was answered. Retry the same request.",
        RETRY_AFTER_S
      )
    );
  }

  let d = a.kept;
  if (!d) {
    const made = is_custom(t.id)
      ? await custom_made(ctx, t, a.amount)
      : await np_made(ctx, t, a.amount);
    if ("kind" in made) return made;
    d = made;
    await a.keep(d);
  }

  const [exists] = await db
    .select({ id: donations.id })
    .from(donations)
    .where(eq(donations.id, ctx.don_id));
  if (!exists) {
    const coin_amount = Number(d.coin_amount);
    const usd = total_of(a.amount) / 100;
    // checkout's lines, in the coin: each part at the deposit's own ratio
    const in_coin = (x: number) => (x * coin_amount) / usd;
    await donation_put(db, {
      ...to_row(
        {
          ...ctx,
          intent: {
            ...ctx.intent,
            currency: t.code,
            amount: {
              base: in_coin(ctx.intent.amount.base),
              tip: in_coin(ctx.intent.amount.tip),
              fee_allowance: in_coin(ctx.intent.amount.fee_allowance),
            },
          },
        },
        t,
        ctx.don_id,
        d.usdpu
      ),
      via_extra: d.via_extra,
    });
    if (t.id.startsWith("man_")) {
      await manual_intent_notice(ctx, t, ctx.don_id, coin_amount, d.usdpu);
    }
  }

  const { via_extra: _, usdpu: __, ...deposit } = d;
  return {
    kind: "made",
    answer: {
      id: ctx.don_id,
      client: { provider: "crypto", token: ctx.don_id },
      deposit,
    },
  };
}
