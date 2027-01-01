import * as v from "valibot";
import { countries, country_names } from "../constants/countries";
import { country_to_currency } from "../constants/country-currency";
import { type IReg, payout_holder_name } from "./schema";

/** the currencies an account can hold, iso 4217, a to z */
export const wire_currencies = [
  // XCG: Curaçao and Sint Maarten banks print either XCG or ANG
  ...new Set([...Object.values(country_to_currency), "XCG"]),
].sort();

/** where a bank's wire code is the u.s. routing number */
const ROUTED = [
  "United States",
  "American Samoa",
  "Guam",
  "Northern Mariana Islands",
  "Puerto Rico",
  "United States Virgin Islands",
];
export const is_routed = (bank_country: string | null | undefined) =>
  !!bank_country && ROUTED.includes(bank_country);

export const bank_code_label = (bank_country: string | null | undefined) =>
  is_routed(bank_country) ? "Routing number" : "SWIFT code";

/** a bank code or currency as stored: no spaces or hyphens, in capitals */
export const clean_code = (x: string) => x.replace(/[\s-]/g, "").toUpperCase();

const ROUTING = /^\d{9}$/;
const SWIFT = /^[A-Z]{6}[A-Z0-9]{2}(?:[A-Z0-9]{3})?$/;
const valid_bank_code = (country: string | null, code: string) =>
  (is_routed(country) ? ROUTING : SWIFT).test(code);

const REQUIRED = "Required";
const text = v.pipe(
  v.string(REQUIRED),
  v.trim(),
  v.nonEmpty(REQUIRED),
  v.maxLength(300, ({ requirement }) => `Use at most ${requirement} characters`)
);
const one_of = (list: string[]) =>
  v.pipe(
    v.string(REQUIRED),
    v.nonEmpty(REQUIRED),
    v.check((x) => list.includes(x), "Choose one from the list")
  );

const wire_fields = v.object({
  account_holder: text,
  /** a name in `countries` */
  bank_country: one_of(country_names),
  currency: one_of(wire_currencies),
  bank_name: text,
  /** the swift code, or the routing number where `is_routed` */
  bank_code: v.pipe(text, v.transform(clean_code)),
  /** the account number, or the iban where the country uses one */
  account_number: text,
  holder_address: text,
});

/** the bank account an applicant confirms for a manual wire. every value is
 * required: staff type them into the bank that sends it */
export const wire_details = v.pipe(
  wire_fields,
  v.forward(
    v.partialCheck(
      [["bank_country"], ["bank_code"]],
      (x) => valid_bank_code(x.bank_country, x.bank_code),
      ({ input }) =>
        is_routed(input.bank_country)
          ? "Enter the 9 digits"
          : "Enter the 8 or 11 characters"
    ),
    ["bank_code"]
  )
);
export interface IWireDetails extends v.InferOutput<typeof wire_details> {}
export type TWireKey = keyof IWireDetails;
export const wire_keys = Object.keys(wire_fields.entries) as TWireKey[];

/** the same values as ai read them; null for one the statement doesn't print */
export type IWireRead = { [K in TWireKey]: string | null };

/** an applicant's bank statement and what came of it */
export interface IRegWire {
  statement_url: string;
  /** null when it couldn't be read */
  read: IWireRead | null;
  /** when the reading ended, well or not; null while it runs */
  read_at: string | null;
  /** the legal name the reading compared the account holder's with; null when
   * the organization had none yet */
  name_sent: string | null;
  /** its verdict; null when there is none */
  name_matches: boolean | null;
  confirmed: IWireDetails | null;
}

const COUNTRY_BY_CODE = new Map(
  Object.entries(countries)
    .filter(([, c]) => c.code)
    .map(([name, c]) => [c.code, name])
);
/** what ai answered, held to what the form takes: a value it can't take is one
 * that wasn't read. null when nothing was */
export const wire_read_of = (
  raw: Record<Exclude<TWireKey, "bank_country">, string | null> & {
    /** iso 3166-1 alpha-2 */
    bank_country: string | null;
  }
): IWireRead | null => {
  const line = (x: string | null) => x?.trim().slice(0, 300) || null;
  const bank_country =
    COUNTRY_BY_CODE.get(clean_code(raw.bank_country ?? "")) ?? null;
  const currency = clean_code(raw.currency ?? "");
  const code = clean_code(raw.bank_code ?? "");
  const read: IWireRead = {
    account_holder: line(raw.account_holder),
    bank_country,
    currency: wire_currencies.includes(currency) ? currency : null,
    bank_name: line(raw.bank_name),
    bank_code: valid_bank_code(bank_country, code) ? code : null,
    account_number: line(raw.account_number),
    holder_address: line(raw.holder_address),
  };
  // a country or a currency alone is no reading: any document names one
  return read.account_holder || read.account_number || read.bank_name
    ? read
    : null;
};

const bare = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
/** one name, whatever its capitals, accents, spaces and punctuation */
export const same_name = (a: string, b: string) => bare(a) === bare(b);

/** the legal name the account should be in. a fiscally sponsored project has
 * none until it answers its agreement */
export const wire_legal_name = (
  r: Pick<
    IReg,
    | "o_type"
    | "o_name"
    | "o_payout_holder_type"
    | "o_legal_name"
    | "o_payout_holder_name"
  >
): string | undefined =>
  r.o_type === "us-model-c"
    ? payout_holder_name(r)
    : r.o_name?.trim() || undefined;

/** whether `holder` stands as a name that isn't the organization's. ai's
 * verdict settles it for the name it was given; a name changed since then has
 * to be the holder's own */
export const name_differs = (
  wire: Pick<IRegWire, "name_sent" | "name_matches">,
  holder: string,
  legal_name: string | undefined
): boolean => {
  if (!legal_name || wire.name_sent == null || wire.name_matches == null)
    return false;
  if (same_name(holder, legal_name)) return false;
  return same_name(wire.name_sent, legal_name) ? !wire.name_matches : true;
};

/** the read values an applicant changed. filling in one that wasn't read is no
 * change */
export const wire_changes = (
  read: IWireRead | null,
  now: Partial<IWireDetails>
): TWireKey[] =>
  read
    ? wire_keys.filter((k) => read[k] !== null && (now[k] ?? "") !== read[k])
    : [];

const currency_names = new Intl.DisplayNames(["en"], {
  type: "currency",
  fallback: "none",
});
/** "US Dollar", or nothing for a currency this runtime has no name for */
export const currency_name = (code: string): string => {
  try {
    return currency_names.of(code) ?? "";
  } catch {
    return "";
  }
};
