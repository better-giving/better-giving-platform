import type Stripe from "stripe";
import { to_units } from "../helpers/decimal";
import { to_full_or_anonymous } from "../helpers/name";
import { currency_precision } from "../helpers/stripe";
import type { IDonationUpdate, IFrom, TStatus } from "./interfaces";
import type { IAmount, IDonor } from "./schema";

export const amnt_sum = ({ base, tip, fee_allowance: fa }: IAmount): number => {
  return base + tip + fa;
};
export const to_from = (donor: IDonor): IFrom => {
  return {
    from_email: donor.email,
    from_name: to_full_or_anonymous(donor.first_name, donor.last_name),
    from_title: donor.title,
    from_company_name: donor.company_name,
    from_addr_street: donor.address?.street,
    from_addr_city: donor.address?.city,
    from_addr_state: donor.address?.state,
    from_addr_zip_code: donor.address?.zip_code,
    from_addr_country: donor.address?.country,
  };
};

/**
 * the payer parts paypal reports. structural rather than borrowed from the sdk
 * because the two callers read two different paypal shapes — a capture
 * response's `payment_source.paypal|venmo` and a webhook event's payer — and
 * only these fields are common to both.
 */
export interface IPaypalPayer {
  email_address?: string;
  name?: { given_name?: string; surname?: string };
  address?: {
    address_line_1?: string;
    address_line_2?: string;
    /** state / province */
    admin_area_1?: string;
    /** city */
    admin_area_2?: string;
    postal_code?: string;
    country_code?: string;
  };
}

/** whether a paypal payer address carries a street or city (the same test
 * `$/pg/queries/donation` runs on the way in) */
export const has_paypal_addr = (addr?: IPaypalPayer["address"]): boolean =>
  Boolean(addr?.address_line_1 || addr?.address_line_2 || addr?.admin_area_2);

/**
 * what paypal knows about the payer, as a donation patch.
 *
 * every part is optional and independently present, so each is written only
 * when it arrives — the address excepted, which is written as a unit and left
 * alone when `existing` already holds a street or city.
 */
export const paypal_donor_update = (
  payer: IPaypalPayer,
  existing: Pick<IFrom, "from_addr_street" | "from_addr_city"> | undefined
): IDonationUpdate => {
  const { email_address: email, name, address: addr } = payer;
  const update: IDonationUpdate = {};

  const normalized_email = email?.trim().toLowerCase();
  if (normalized_email) update.from_email = normalized_email;

  // guard the raw parts — `to_full_or_anonymous` defaults to "Anonymous",
  // which would clobber the form-entered name recorded at intent time
  if (name?.given_name || name?.surname) {
    update.from_name = to_full_or_anonymous(name.given_name, name.surname);
  }

  // the address is ONE value, not five. `donation_update` patches the addr
  // jsonb key by key, so writing the parts independently would mix paypal's
  // record with another source. a donation that already holds an address keeps
  // it; otherwise paypal's address is written whole (with empty strings
  // clearing parts paypal lacks, which every consumer filters out). `street ||
  // city` is the same has-an-address test `$/pg/queries/donation` runs on the
  // way in.
  const has_stored_addr = Boolean(
    existing?.from_addr_street || existing?.from_addr_city
  );
  if (!has_stored_addr && has_paypal_addr(addr)) {
    update.from_addr_street = [addr?.address_line_1, addr?.address_line_2]
      .filter(Boolean)
      .join(" ");
    update.from_addr_city = addr?.admin_area_2 ?? "";
    update.from_addr_state = addr?.admin_area_1 ?? "";
    update.from_addr_zip_code = addr?.postal_code ?? "";
    update.from_addr_country = addr?.country_code ?? "";
  }

  return update;
};

export const status_flags: { [key in TStatus]: string } = {
  // visible status
  intent: "10",
  // invisible status
  refunded: "06",
  settled: "05",
  confirmed: "04",
  created: "03",
  failed: "02",
  refunded_loss: "06",
  cancelled: "01",
  expired: "00",
};

/** how a gift sent straight to our bank arrived; undefined for every other via */
export const bank_transfer_name = (via: string): string | undefined => {
  if (via === "ach") return "ACH transfer";
  if (via === "wire") return "wire transfer";
};

/** a check its donor pledged on the nonprofit's own site, so staff recorded the
 * day it arrived. any other cheque's date is the day staff recorded it */
export const is_pledged_check = (d: { via: string; source: string }): boolean =>
  d.via === "cheque" && d.source === "partner-api";

/** why a payment method has no dashboard receipt; undefined when a tax receipt or (for chariot) a non-tax donation summary can be sent */
export const no_tax_receipt_reason = (via: string): string | undefined => {
  if (via === "daf") {
    return "DAF grants have no tax receipt from Better Giving because your DAF provider issues one when you contribute to your DAF.";
  }
  if (via === "match") {
    return "Employer matching gifts have no tax receipt for you because the gift comes from your employer.";
  }
};

export const via_name = (via: string): string => {
  if (via.startsWith("crypto")) return "Crypto";
  if (via.startsWith("chariot") || via === "daf") return "DAF";
  if (via.startsWith("paypal")) return "PayPal";
  if (via === "cash") return "Cash";
  if (via === "ach") return "ACH";
  if (via === "wire") return "Wire transfer";
  if (via === "cheque" || via === "check") return "Cheque";
  // the employer's own gift, not the donor's. named rather than left as the raw
  // token because this label reaches the donor, the nonprofit and zapier — the
  // token itself is what `match_funnel` filters on and means nothing outside pg.
  if (via === "match") return "Employer match";
  if (via === "stocks") return "Stocks";
  if (via === "ira_qcd") return "IRA / QCD";
  if (via === "unknown") return "Unknown";
  if (via.startsWith("stripe")) {
    const [_, method] = via.split(":");
    switch (method as Stripe.PaymentMethod.Type) {
      // cards
      case "card":
      case "card_present":
        return "Card";
      case "kr_card":
        return "Card (Korea)";

      // digital wallets
      case "link":
        return "Link";
      case "paypal":
        return "PayPal";
      case "amazon_pay":
        return "Amazon Pay";
      case "cashapp":
        return "Cash App";
      case "revolut_pay":
        return "Revolut Pay";
      case "samsung_pay":
        return "Samsung Pay";

      // bank transfers & direct debits
      case "us_bank_account":
        return "Bank Transfer (US)";
      case "acss_debit":
        return "Bank Debit (Canada)";
      case "au_becs_debit":
        return "Bank Debit (Australia)";
      case "bacs_debit":
        return "Bank Debit (UK)";
      case "sepa_debit":
        return "Bank Debit (SEPA)";
      case "pay_by_bank":
        return "Bank Transfer";

      // buy now pay later
      case "affirm":
        return "Affirm";
      case "afterpay_clearpay":
        return "Afterpay/Clearpay";
      case "alma":
        return "Alma";
      case "klarna":
        return "Klarna";
      case "zip":
        return "Zip";

      // regional payment methods - europe
      case "bancontact":
        return "Bancontact";
      case "blik":
        return "BLIK";
      case "eps":
        return "EPS";
      case "giropay":
        return "Giropay";
      case "ideal":
        return "iDEAL";
      case "mobilepay":
        return "MobilePay";
      case "multibanco":
        return "Multibanco";
      case "p24":
        return "Przelewy24";
      case "sofort":
        return "Sofort";
      case "swish":
        return "Swish";
      case "twint":
        return "TWINT";

      // regional payment methods - asia pacific
      case "alipay":
        return "Alipay";
      case "wechat_pay":
        return "WeChat Pay";
      case "grabpay":
        return "GrabPay";
      case "kakao_pay":
        return "Kakao Pay";
      case "naver_pay":
        return "Naver Pay";
      case "payco":
        return "PAYCO";
      case "paynow":
        return "PayNow";
      case "fpx":
        return "FPX";
      case "promptpay":
        return "PromptPay";

      // regional payment methods - latin america
      case "boleto":
        return "Boleto";
      case "oxxo":
        return "OXXO";
      case "pix":
        return "Pix";

      // other
      case "konbini":
        return "Konbini";
      case "customer_balance":
        return "Customer Balance";
      case "interac_present":
        return "Interac";

      default:
        return "Stripe";
    }
  }
  return via;
};

export const partition = ({
  tip,
  fee_allowance,
  base,
}: IAmount): /**  partition based on original proportions of IAmount */
((total_to_partition: number) => IAmount) => {
  const total = base + tip + fee_allowance;

  const tr = tip / total;
  const far = fee_allowance / total;

  return (num) => {
    const tip = num * tr;
    const fa = num * far;
    const base = num - tip - fa;
    return { tip, base, fee_allowance: fa };
  };
};

/** what a renewal that took `charged` records: its order's `amount` when it
 * took the whole total, else `charged` split in the order's proportions, each
 * part at the currency's precision. a subscription can bill less than its
 * order's total (some bill it in whole units, without the cents) or more
 * (paypal can add a failed cycle's amount to the next charge) */
export const charged_amount = (
  amount: IAmount,
  charged: number,
  currency: string
): IAmount => {
  const precision = currency_precision(currency);
  const units = to_units(charged, precision);
  // an order's parts can be finer than the smallest unit a processor charges
  if (units === to_units(amnt_sum(amount), precision)) return amount;

  const parts = partition(amount)(units);
  const tip = Math.round(parts.tip);
  const fee_allowance = Math.round(parts.fee_allowance);
  const major = (x: number) => x / 10 ** precision;
  return {
    base: major(units - tip - fee_allowance),
    tip: major(tip),
    fee_allowance: major(fee_allowance),
  };
};

export const is_paid = (status: TStatus): status is "confirmed" | "settled" => {
  return status === "confirmed" || status === "settled";
};
