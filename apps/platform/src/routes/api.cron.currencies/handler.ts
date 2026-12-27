import { report_error } from "@/errors/report";
import { openexchange } from "$/env";
import { stripe } from "$/kit/stripe";
import { save_stripe_currencies } from "$/partner/currencies";
import { db } from "$/pg/db";
import { currency_rates_put } from "$/pg/queries/country";

export async function index() {
  const res = await fetch(
    `https://openexchangerates.org/api/latest.json?app_id=${openexchange.app_id}&base=USD`
  );
  if (!res.ok) throw res;

  const { rates } = await res.json();

  // SLL is now SLE
  const { SLL, ...other_rates } = rates;

  const put = await currency_rates_put("USD", other_rates);
  console.info(put);

  // what hosted sites are offered. a failure is only reported: the rates are
  // saved, the saved list stays, and the next tick tries again
  try {
    const { supported_payment_currencies } =
      await stripe.countrySpecs.retrieve("US");
    await save_stripe_currencies(db, supported_payment_currencies);
  } catch (err) {
    report_error(err, { where: "stripe currencies" });
  }
  return { statusCode: 200 };
}
