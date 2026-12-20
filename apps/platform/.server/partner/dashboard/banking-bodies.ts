import * as v from "valibot";
import { QUOTE_ID } from "./wise-relay";

/** a three-letter currency code, in either case; wise takes it upper */
export const Currency = v.pipe(
  v.string(),
  v.regex(/^[A-Za-z]{3}$/),
  v.toUpperCase()
);

/** the account fields wise asked for, as its requirements name them. their
 * shape is wise's, so only their size is ours to bound */
const Details = v.pipe(
  v.record(v.pipe(v.string(), v.maxLength(100)), v.unknown()),
  v.check((d) => JSON.stringify(d).length <= 10_000)
);

export const Recipient = v.strictObject({
  type: v.pipe(v.string(), v.regex(/^[\w-]{1,64}$/)),
  account_holder_name: v.pipe(
    v.string(),
    v.trim(),
    v.minLength(1),
    v.maxLength(200)
  ),
  currency: Currency,
  details: Details,
});

export const RequirementsBody = v.strictObject({
  quote_id: v.pipe(v.string(), v.regex(QUOTE_ID)),
  recipient: Recipient,
});

export const ApplicationBody = v.strictObject({
  ...Recipient.entries,
  document_id: v.pipe(v.string(), v.minLength(1), v.maxLength(200)),
});

/** a value's keys in a fixed order at every depth, so a retry whose json
 * only lists them differently hashes the same */
export const sorted = (x: unknown): unknown => {
  if (Array.isArray(x)) return x.map(sorted);
  if (x && typeof x === "object") {
    return Object.fromEntries(
      Object.keys(x)
        .sort()
        .map((k) => [k, sorted((x as Record<string, unknown>)[k])])
    );
  }
  return x;
};
