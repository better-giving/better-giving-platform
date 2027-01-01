import { MIN_DONATION_USD } from "@/constants/common";
import { paypal_currencies } from "@/constants/paypal";
import type { IDonation } from "@/donations";
import { paypal_charge } from "@/donations/paypal-charge";
import { report_error } from "@/errors/report";
import { rd2num } from "@/helpers/decimal";
import { put_or_reuse } from "$/donation-intents/put-once";
import { type Refusal, refuse, to_response } from "$/donation-intents/refusal";
import { db } from "$/pg/db";
import { donation_update } from "$/pg/queries/donation";
import { unit_per_usd } from "$/unit-per-usd";
import {
  type Ctx,
  type IntentResult,
  type Provider,
  REFUSED_COPY,
} from "../types";
import { create_order } from "./create-order";
import { CYCLE_CAP, create_subs } from "./create-subs";

/** the order or subscription, refusals as data (see `stripe_create`) */
export const paypal_create = async ({
  to,
  from,
  via_extra,
  don_id,
  intent,
}: Ctx): Promise<Refusal | IntentResult> => {
  // venmo rides paypal's rail: its donor reads the method they clicked
  const method = via_extra === "venmo" ? "Venmo" : "PayPal";
  const scale = paypal_currencies[intent.currency];
  if (scale === undefined) {
    return refuse(
      "unsupported",
      `${method} doesn't accept ${intent.currency}. Try another payment method.`
    );
  }
  const charge = paypal_charge(intent.amount, scale);

  // refused before the donation row or a paypal object exists. in a currency
  // with cents, a total too large to print as a plain decimal reads as NaN, and
  // the negation refuses that too
  if (intent.frequency !== "one-time" && !(Number(charge.total) < CYCLE_CAP)) {
    console.info(`[resp] 400 - paypal cycle total: ${charge.total}`);
    return refuse("invalid", REFUSED_COPY);
  }

  const upusd = await unit_per_usd(intent.currency);
  const base_usd = rd2num(charge.amount.base / upusd, 1);
  if (base_usd < MIN_DONATION_USD) {
    const usd = `${MIN_DONATION_USD} USD`;
    return refuse(
      "below_minimum",
      intent.currency === "USD"
        ? `The minimum ${method} donation is ${usd}.`
        : `The minimum ${method} donation is ${usd}, or its equivalent in ${intent.currency}.`,
      400,
      { minimum_usd: MIN_DONATION_USD, upusd }
    );
  }

  const r_id = don_id ?? crypto.randomUUID();
  const now = new Date().toISOString();
  const r: IDonation = {
    id: r_id,
    status: "created",
    via: "paypal",
    upusd,
    created_at: now,
    updated_at: now,
    ...to,
    ...from,
    ...intent,
    amount: charge.amount,
  };
  const don = await put_or_reuse(db, r, !!don_id);

  let tx_id: string;
  try {
    if (intent.frequency === "one-time") {
      tx_id = await create_order({
        order_id: don.id,
        currency: don.currency,
        to,
        npo_name: to.to_name,
        charge,
        via_extra,
      });
    } else {
      tx_id = await create_subs({
        charge,
        to,
        order_id: don.id,
        freq: intent.frequency,
        currency: don.currency,
      });
    }
  } catch (err) {
    // nothing at paypal for the donor to approve, so the row is not pending
    // a caller that minted the id closes the row itself (see `stripe_create`)
    if (!don_id) {
      await donation_update(db, don.id, { status: "failed" }).catch((e) =>
        report_error(e, { don_id: don.id })
      );
    }
    throw err;
  }

  return {
    don_id: don.id,
    body: { tx_id, don_id: don.id, amount: charge.total },
  };
};

export const paypal_intent: Provider = async (ctx) =>
  to_response(await paypal_create(ctx));
