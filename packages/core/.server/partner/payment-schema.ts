import * as v from "valibot";
import { $, $req } from "@/schemas";

export const METHODS = [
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
] as const;
export type Method = (typeof METHODS)[number];

/** the methods a donor sends through their own broker or IRA custodian: no
 * processor charges them, and staff record what arrives */
export const PLEDGE_METHODS = [
  "stock",
  "ira_qcd",
] as const satisfies readonly Method[];
export type PledgeMethod = (typeof PLEDGE_METHODS)[number];

export const is_pledge_method = (method: string): method is PledgeMethod =>
  (PLEDGE_METHODS as readonly string[]).includes(method);

const minor = v.pipe(v.number(), v.safeInteger(), v.minValue(0));

const named = v.object({ id: $req, name: $ });

const origin = v.pipe($req, v.url());

/** a name or code staff read in a mail: never a link, so no `:` or `@`, and no
 * `word.tld`, which a mail client turns into one ("T. Rowe" keeps its space).
 * an accent is a letter, or a mark (`\p{M}`) typed after one */
const mail_text = v.pipe(
  $req,
  v.maxLength(100),
  v.regex(
    /^(?!.*[\p{L}\p{M}\d-]\.\p{L}{2,})[\p{L}\p{M}\d &'‘’.,()*/-]+$/u,
    "Use letters, numbers, spaces and & ' . , ( ) * / - only, and no web address"
  )
);

/** a count of shares, as decimal text */
const shares = v.pipe(
  v.string(),
  v.regex(
    /^(?=.*[1-9])\d{1,8}(\.\d{1,6})?$/,
    "Must be over 0, with up to 8 digits before the point and 6 after"
  )
);

/** the donor's page for a gift on the nonprofit's own site. `create_gift`
 * checks that the host is that site's */
const gift_url = v.pipe(
  $req,
  v.regex(
    /^https:\/\/[a-z0-9.-]+\/gift\/[A-Za-z0-9_-]+$/,
    "Must be https://<the site's address>/gift/<token>."
  )
);

/** `POST /payments`, as the contract names it. a field the contract doesn't
 * name is ignored: additions stay inside v1 */
export const payment_request = v.object({
  gift_id: v.pipe($req, v.maxLength(200)),
  amount: v.object({
    gift: minor,
    gift_fee_cover: minor,
    contribution: minor,
    contribution_fee_cover: minor,
  }),
  // upper-cased by `create_payment`: the wire schema cannot express a transform
  currency: $req,
  method: v.picklist(METHODS),
  coin: v.optional($req),
  contribution_offered: v.boolean(),
  deployment_origin: origin,
  page_origin: v.optional(origin),
  donor_ip: v.optional($req),
  donor: v.object({
    email: v.pipe($req, v.email("Check the email for correctness")),
    first_name: v.optional($),
    last_name: v.optional($),
  }),
  tribute: v.optional(
    v.object({
      kind: v.picklist(["honor", "memory"]),
      honoree: $req,
      notify: v.optional(
        v.object({ name: $req, email: v.pipe($req, v.email()) })
      ),
    })
  ),
  form: named,
  campaign: v.optional(named),
  program: v.optional(named),
  authorized_session_id: v.optional($req),
  stock: v.optional(
    v.object({
      ticker: v.pipe(
        v.string(),
        v.regex(
          /^[A-Za-z0-9.-]{1,10}$/,
          "Must be 1 to 10 letters, digits, dots or hyphens."
        )
      ),
      shares,
      contribution_shares: v.optional(shares),
    })
  ),
  custodian: v.optional(mail_text),
  reference: v.optional(mail_text),
  gift_url: v.optional(gift_url),
});

export type PaymentRequest = v.InferOutput<typeof payment_request>;

/** the intervals readiness can name; readiness `intervals` decides which a
 * method takes for this nonprofit */
export const INTERVALS = ["weekly", "monthly", "yearly"] as const;
export type Interval = (typeof INTERVALS)[number];

/** `POST /recurring`: the payment's body plus `interval` and `donor_page_url` */
export const recurring_request = v.object({
  ...payment_request.entries,
  interval: v.picklist(INTERVALS),
  donor_page_url: v.pipe($req, v.url()),
});

export type RecurringRequest = v.InferOutput<typeof recurring_request>;
