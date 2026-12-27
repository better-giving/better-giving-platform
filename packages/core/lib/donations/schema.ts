import { EMAILS } from "@better-giving/brand";
import * as v from "valibot";
import { $, $int_gte1, $req, frequency } from "../schemas";

const donation_sources = ["bg-marketplace", "bg-widget", "bg-agent"] as const;
export const donation_source = v.picklist(donation_sources);
export type TDonationSource = v.InferOutput<typeof donation_source>;

const donor_titles = ["Mr", "Mrs", "Ms", "Mx", ""] as const;
export const donor_title = v.picklist(donor_titles);
export type TDonorTitle = v.InferOutput<typeof donor_title>;

const pct = v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(100));
export const allocation = v.pipe(
  v.object({
    liq: pct,
    lock: pct,
    cash: pct,
  }),
  v.check((x) => x.liq + x.lock + x.cash === 100, "Allocation must sum to 100%")
);
export interface IAllocation extends v.InferOutput<typeof allocation> {}

export const page_opts = v.object({
  limit: v.optional($int_gte1),
  next: v.optional(v.string()),
});
export interface IPageOpts extends v.InferOutput<typeof page_opts> {}

/** a calendar day as its first or last instant in utc, the zone the dates on
 * the donations tables are in. may be after today: a year is exported before
 * it ends */
const utc_day = (edge: "start" | "end") =>
  v.union([
    v.literal(""),
    v.pipe(
      v.string(),
      v.transform((x) => new Date(x)),
      v.date("invalid date"),
      v.transform((x) => {
        const [day] = x.toISOString().split("T");
        return `${day}T${edge === "start" ? "00:00:00.000" : "23:59:59.999"}Z`;
      })
    ),
  ]);

const donations_search_raw = v.object({
  ...page_opts.entries,
  date_start: v.optional(utc_day("start")),
  date_end: v.optional(utc_day("end")),
});
export const donations_search = v.pipe(
  donations_search_raw,
  v.forward(
    v.partialCheck(
      [["date_start"], ["date_end"]],
      ({ date_start: a, date_end: b }) => {
        return a && b ? a <= b : true;
      },
      "start date must be earlier than end date"
    ),
    ["date_start"]
  )
);
export interface IDonationsSearch extends v.InferOutput<
  typeof donations_search_raw
> {}

const vias = ["card", "bank", "crypto", "chariot", "paypal"] as const;

const via = v.picklist(vias);
/** used in client validation */
const donor_address_fv_raw = v.object({
  street: $req,
  city: $req,
  state: $,
  zip_code: $req,
  /** country name */
  country: $req,
  uk_gift_aid: v.optional(v.boolean()),
});

/** used in server validation, where requestor might not have all the information (e.g .express checkouts) */
const donor_address = v.object({
  street: v.optional($),
  city: v.optional($),
  state: v.optional($),
  zip_code: v.optional($),
  /** country name */
  country: v.optional($),
  uk_gift_aid: v.optional(v.boolean()),
});

export interface IDonorAddress extends v.InferOutput<typeof donor_address> {}

const donor_address_fv = v.pipe(
  donor_address_fv_raw,
  v.forward(
    v.partialCheck(
      [["country"], ["state"]],
      ({ country: c, state: s }) => {
        if (/united states/i.test(c)) {
          return s.trim().length > 0;
        }
        return true;
      },
      "required"
    ),
    ["state"]
  )
);

export interface IDonorAddressFv extends v.InferOutput<
  typeof donor_address_fv_raw
> {}

export const donor_address_fv_init: IDonorAddressFv = {
  street: "",
  city: "",
  state: "",
  zip_code: "",
  country: "",
};

export const donor_public_msg_max_length = 500;
export const donor_public_msg = v.pipe(
  $req,
  v.maxLength(
    donor_public_msg_max_length,
    (x) => `max ${x.requirement} characters`
  )
);
export const donor_msg_to_npo_max_length = 500;
export const donor_msg_to_npo = v.pipe(
  $req,
  v.maxLength(
    donor_msg_to_npo_max_length,
    (x) => `max ${x.requirement} characters`
  )
);
/** used in client validation */
export const donor_fv = v.object({
  email: v.pipe($req, v.email("Please check your email for correctness")),
  title: donor_title,
  first_name: $req,
  last_name: $req,
  company_name: v.optional($),
  address: v.optional(donor_address_fv),
});
export interface IDonorFv extends v.InferOutput<typeof donor_fv> {}
/** used in server validation, where requestor might not have all the information (e.g .express checkouts) */
const donor = v.object({
  email: v.pipe(
    $,
    v.email("Please check your email for correctness"),
    v.toLowerCase()
  ),
  title: v.optional(donor_title),
  first_name: v.optional($),
  last_name: v.optional($),
  company_name: v.optional($),
  // only email is required
  address: v.optional(donor_address),
});

export interface IDonor extends v.InferOutput<typeof donor> {}

export const donor_fv_blank: IDonorFv = {
  title: "",
  first_name: "",
  last_name: "",
  email: "",
};
// stands in until the processor tells us the donor's real address. it has to be a
// real inbox rather than a sentinel: a mail that goes to `from_email` as it is
// reaches us instead of bouncing. `to_donor` and the paypal webhook compare
// against it to tell "not known yet" from a real address.
export const PLACEHOLDER_EMAIL = EMAILS.hi;

export const donor_fv_init: IDonorFv = {
  title: "",
  first_name: "unknown",
  last_name: "unknown",
  email: PLACEHOLDER_EMAIL,
};

const money = v.pipe(v.number(), v.minValue(0));

const amount = v.object({
  base: money,
  tip: money,
  fee_allowance: money,
});

export interface IAmount extends v.InferOutput<typeof amount> {}

const uuid = v.pipe($, v.uuid());

const program = v.object({
  id: uuid,
  name: $req,
});

export interface IProgram extends v.InferOutput<typeof program> {}

export const to_id = v.union([$int_gte1, uuid]);

export const from_msg_max_length = 250;
const tribute_notif = v.object({
  to_email: v.pipe($req, v.email("invalid email")),
  to_fullname: $req,
  from_msg: v.pipe(
    $,
    v.maxLength(from_msg_max_length, (x) => `max ${x.requirement} characters`)
  ),
});

export const tribute = v.object({
  full_name: $req,
  notif: v.optional(tribute_notif),
});

export type ITribute = v.InferOutput<typeof tribute>;

export const intent = v.object({
  via,
  /** chariot:workflow-session-id, stripe: verify_urls etc. */
  via_extra: $,
  amount,
  currency: v.pipe($req, v.toUpperCase()),
  to_id,
  program: v.optional(program),
  donor,
  source: donation_source,
  form_id: v.optional($req),
  frequency,
  campaign_id: v.optional(uuid),
});

export interface IDonationIntent extends v.InferOutput<typeof intent> {}

export interface IStripeIntentReturn {
  client_secret: string;
  order_id: string;
}
