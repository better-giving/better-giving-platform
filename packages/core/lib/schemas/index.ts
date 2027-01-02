import {
  array,
  boolean,
  check,
  custom,
  excludes,
  gtValue,
  type InferOutput,
  integer,
  lazy,
  length,
  literal,
  maxLength,
  minLength,
  minValue,
  nonEmpty,
  number,
  object,
  picklist,
  pipe,
  regex,
  someItem,
  string,
  toLowerCase,
  transform,
  trim,
  union,
  url,
} from "valibot";
import { amount_num, decimal_str } from "./amount";
import { segment_block } from "./route-segments";

export const file_obj = object({
  name: string(),
  publicUrl: pipe(string(), url()),
});

export const org_designations = [
  "Charity",
  "Religious Organization",
  "University",
  "Hospital",
  "Other",
] as const;

export const org_designation = picklist(org_designations, "required");
export type OrgDesignation = InferOutput<typeof org_designation>;

const unsdg_nums = [
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17,
] as const;

export const unsdg_num = picklist(unsdg_nums);
export type UnSdgNum = InferOutput<typeof unsdg_num>;

const envs = ["staging", "production"] as const;
export const env = picklist(envs);
export type Environment = InferOutput<typeof env>;

const donate_method_ids = [
  "stripe",
  "stripe_bank",
  "daf",
  "stocks",
  "ira_qcd",
  "crypto",
] as const;
export const donate_method_id = picklist(donate_method_ids, "required");
export type DonateMethodId = InferOutput<typeof donate_method_id>;

export const $ = pipe(string("required"), trim());
export const $req = pipe($, nonEmpty("required"));

export const int_gte1 = pipe(number(), integer(), minValue(1));
export const $int_gte1 = pipe(
  $,
  transform((x) => +x),
  int_gte1
);

const num_gt0 = pipe(number(), minValue(0, "must be > 0"));

const $req_num_gt0 = pipe(
  $req,
  transform((x) => +x),
  num_gt0,
  transform((x) => x.toString())
);

export const $num_gt0_fn = ({
  required = false,
}: {
  required?: boolean;
} = {}) => {
  return lazy((x) => {
    if (!x && required) return $req;
    if (!x) return $;
    return $req_num_gt0;
  });
};

const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TLD_LABEL = /^(?:[a-z]{2,}|xn--[a-z0-9-]{2,})$/;

// chromium percent-encodes spaces and forbidden host chars instead of
// rejecting them, whereas workerd/node reject per whatwg. check the parsed
// host so client and server refuse the same inputs.
const has_valid_host = (raw: string): boolean => {
  if (/^https:\/\/(?:\/|[^/?#]*@)/.test(raw)) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username || u.password) return false;
    const host = u.hostname;
    if (!host || host.length > 253) return false;
    const labels = host.split(".");
    if (labels.length < 2) return false;
    const tld = labels.at(-1)!;
    return labels.every((l) => HOST_LABEL.test(l)) && TLD_LABEL.test(tld);
  } catch {
    return false;
  }
};

export const https_url = (opts?: { required?: boolean }) => {
  return lazy((x) => {
    if (typeof x === "string" ? !x.trim() : !x) {
      return (opts?.required ?? false) ? $req : $;
    }
    return pipe(
      $,
      transform((v) =>
        /^https:\/\//i.test(v) ? `https://${v.slice(8)}` : `https://${v}`
      ),
      check((v) => !/\s/.test(v), "enter a web address without spaces"),
      check(has_valid_host, "invalid url")
    );
  });
};

/** a stored slug as a url names it, for lookup. a stored slug may be longer
 * than a new one is allowed, or equal a route segment, and still resolves */
export const segment_ref = pipe(
  $,
  //must not be id-like
  regex(/^(?!^\d+$)/, "Don't use only numbers"),
  //valid characters
  regex(
    /^[a-zA-Z0-9-._~]+$/,
    "Use only English letters (a-z), numbers, and - . _ ~"
  ),
  excludes("..", "Don't use two dots in a row"),
  custom((x) => {
    const v = x as string;
    return !v.startsWith(".") && !v.endsWith(".");
  }, "Don't start or end with a dot")
);

const segment_max_chars = 30;
/** a new slug, before the route reservation `segment` adds */
export const segment_shape = pipe(
  segment_ref,
  maxLength(
    segment_max_chars,
    ({ requirement: r }) => `Use ${r} characters or fewer`
  )
);

export const segment = pipe(
  segment_shape,
  custom(
    (x) => segment_block(x as string) === undefined,
    (issue) => segment_block(String(issue.input)) ?? "Pick a different slug"
  )
);

// shared with fund slugs. the route reservation is `org_slug` only.
export const slug = lazy((x) => (x ? segment_shape : $));
export const org_slug = lazy((x) => (x ? segment : $));

const REG_NUMBER_MAX = 100;
const REG_NUMBER_CHARS = /^[\p{L}\p{N} ./()_-]+$/u;
const REG_NUMBER_ALNUM = /[\p{L}\p{N}]/u;
const REG_NUMBER_MAX_MSG = ({ requirement: r }: { requirement: number }) =>
  `Use ${r} characters or fewer`;
const REG_NUMBER_CHARS_MSG =
  "Use only letters, numbers, spaces, and - / . ( ) _";
const REG_NUMBER_ALNUM_MSG = "Must include a letter or number";

/** character and length bounds shared by registration intake and org updates */
export const reg_number_format = pipe(
  $,
  maxLength(REG_NUMBER_MAX, REG_NUMBER_MAX_MSG),
  regex(REG_NUMBER_CHARS, REG_NUMBER_CHARS_MSG),
  regex(REG_NUMBER_ALNUM, REG_NUMBER_ALNUM_MSG)
);

/** a nonprofit registration number outside the u.s. ein rule */
export const reg_number = pipe(
  $,
  nonEmpty("required"),
  maxLength(REG_NUMBER_MAX, REG_NUMBER_MAX_MSG),
  regex(REG_NUMBER_CHARS, REG_NUMBER_CHARS_MSG),
  regex(REG_NUMBER_ALNUM, REG_NUMBER_ALNUM_MSG)
);

/** lowercased registration number for application intake */
export const reg_number_lower = (empty_msg?: string) =>
  empty_msg
    ? pipe(
        $,
        nonEmpty(empty_msg),
        maxLength(REG_NUMBER_MAX, REG_NUMBER_MAX_MSG),
        regex(REG_NUMBER_CHARS, REG_NUMBER_CHARS_MSG),
        regex(REG_NUMBER_ALNUM, REG_NUMBER_ALNUM_MSG),
        toLowerCase()
      )
    : pipe(
        $,
        maxLength(REG_NUMBER_MAX, REG_NUMBER_MAX_MSG),
        regex(REG_NUMBER_CHARS, REG_NUMBER_CHARS_MSG),
        regex(REG_NUMBER_ALNUM, REG_NUMBER_ALNUM_MSG),
        toLowerCase()
      );

export const increment_label_max_chars = 60;
export const MAX_NUM_INCREMENTS = 4;

export const increment_label = pipe(
  $,
  maxLength(
    increment_label_max_chars,
    ({ requirement: r }) => `cannot exceed ${r} characters`
  )
);

/** a goal or a preset takes any decimals: rows from before the 2-decimal
 * mask hold more, and refusing one would block a save of the fields beside it.
 * the mask caps what is typed */
const stored_amount = amount_num(Number.POSITIVE_INFINITY);

export const increment_val = pipe(
  $req,
  stored_amount,
  gtValue(0, "must be > 0"),
  transform(decimal_str)
);

export const increment = object({
  value: increment_val,
  label: increment_label,
});

export interface IIncrement extends InferOutput<typeof increment> {}

export const target = union([
  literal("smart"),
  // "0" - none, `${number}` - fixed
  pipe(stored_amount, minValue(0), transform(decimal_str)),
]);

const frequencies = ["one-time", "monthly", "weekly", "annual"] as const;
export const frequency = picklist(
  frequencies,
  "Please select donation frequency"
);

export const donate_freq_opts = pipe(
  array(frequency),
  transform((x) => Array.from(new Set(x))),
  minLength(1, "at least one frequency must be selected"),
  check((x) => x.includes("one-time"), "should allow one-time donations")
);

export const donate_freq_opts_bool = pipe(
  array(boolean()),
  length(4, "should have four frequency options"),
  someItem((x) => x, "select at least one"),
  check(([one_time]) => one_time, "should allow one-time donations")
);

export type TFrequency = InferOutput<typeof frequency>;
