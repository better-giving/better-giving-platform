import * as v from "valibot";
import type { IStock } from "./interfaces";

/** a count of shares, as decimal text */
export const share_count = v.pipe(
  v.string(),
  v.regex(
    /^(?=.*[1-9])\d{1,8}(\.\d{1,6})?$/,
    "Must be over 0, with up to 8 digits before the point and 6 after"
  )
);

/** a stock's ticker symbol, in any case */
export const ticker = v.pipe(
  v.string(),
  v.regex(
    /^[A-Za-z0-9.-]{1,10}$/,
    "Must be 1 to 10 letters, digits, dots or hyphens."
  )
);

/** the company, as staff type it and the receipt prints it */
export const stock_name = v.pipe(
  v.string(),
  v.trim(),
  v.nonEmpty("Enter the company name."),
  v.maxLength(100, "Must be 100 characters or fewer.")
);

/** the ticker as staff type it, in capitals for the receipt */
export const stock_ticker = v.pipe(
  v.string(),
  v.trim(),
  v.nonEmpty("Enter the ticker."),
  ticker,
  v.toUpperCase()
);

const share_format = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 6,
});

/** "10.5 shares of ACME Corporation common stock (ACME)" */
export const stock_text = ({ name, ticker, shares }: IStock): string =>
  `${share_format.format(shares)} ${shares === 1 ? "share" : "shares"} of ${name} (${ticker})`;
