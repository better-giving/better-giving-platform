import * as v from "valibot";
import type { IFormValues } from "./types";

export type TAmountField = "net" | "incoming_fee" | "gross";

export const HOUSE_EMAIL = "settlement@better.giving";

const email_schema = v.pipe(v.string(), v.email());
const iso_date_schema = v.pipe(v.string(), v.isoDate());

/** parses a non-negative USD string into integer cents, matching api.ts */
export function parse_cents(value = ""): number | null {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  const total = Number(match[1] + (match[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(total) ? total : null;
}

/** formats integer cents for input values and API params (e.g. "995.75") */
export function format_cents(cents: number): string {
  return (cents / 100).toFixed(2);
}

/** formats integer cents for display with thousands separators (e.g. "$1,000.00") */
export function format_usd(cents: number): string {
  return `$${(cents / 100).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export interface IDerivedBankAmounts {
  net_cents: number | null;
  incoming_cents: number | null;
  auto_gross_cents: number | null;
  gross_cents: number | null;
  intermediary_cents: number | null;
  shortage_cents: number | null;
  balanced: boolean;
}

/** derives gross (when untouched) and intermediary deduction from integer cents */
export function derive_bank_amounts(input: {
  net: string;
  incoming_fee: string;
  gross: string;
  gross_manual: boolean;
}): IDerivedBankAmounts {
  const net_cents = parse_cents(input.net);
  const incoming_cents = parse_cents(input.incoming_fee);
  const raw_auto =
    net_cents !== null && incoming_cents !== null
      ? net_cents + incoming_cents
      : null;
  const auto_gross_cents =
    raw_auto !== null && Number.isSafeInteger(raw_auto) ? raw_auto : null;
  const gross_cents = input.gross_manual
    ? parse_cents(input.gross)
    : auto_gross_cents;

  let intermediary_cents: number | null = null;
  let shortage_cents: number | null = null;
  if (gross_cents !== null && auto_gross_cents !== null) {
    const diff = gross_cents - auto_gross_cents;
    if (diff >= 0) intermediary_cents = diff;
    else shortage_cents = -diff;
  }

  const balanced =
    net_cents !== null &&
    net_cents >= 1 &&
    incoming_cents !== null &&
    gross_cents !== null &&
    gross_cents >= 1 &&
    intermediary_cents !== null;

  return {
    net_cents,
    incoming_cents,
    auto_gross_cents,
    gross_cents,
    intermediary_cents,
    shortage_cents,
    balanced,
  };
}

/** returns the exact API fields (`gross`, `incoming_fee`, `intermediary_fee`, `net`) */
export function resolved_bank_fields(values: IFormValues) {
  const derived = derive_bank_amounts(values);
  return {
    net:
      derived.net_cents !== null
        ? format_cents(derived.net_cents)
        : values.net.trim(),
    incoming_fee:
      derived.incoming_cents !== null
        ? format_cents(derived.incoming_cents)
        : values.incoming_fee.trim(),
    gross:
      derived.gross_cents !== null
        ? format_cents(derived.gross_cents)
        : values.gross.trim(),
    intermediary_fee:
      derived.intermediary_cents !== null
        ? format_cents(derived.intermediary_cents)
        : "0.00",
  };
}

function is_real_iso_date(day: string): boolean {
  if (!v.is(iso_date_schema, day)) return false;
  const parsed = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(+parsed) && parsed.toISOString().startsWith(day);
}

/** returns the viewer's local calendar date as YYYY-MM-DD */
export function local_today_iso(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export interface IBankStepErrors {
  npo?: string;
  received_on?: string;
  reference?: string;
  net?: string;
  incoming_fee?: string;
  gross?: string;
}

/**
 * validates Step 1 (`Bank transfer`) with progressive error disclosure:
 * empty required fields ask for input; filled-but-invalid fields explain only
 * what is wrong; a balance shortage attaches only to the field that caused it.
 */
export function validate_bank_step(
  values: IFormValues,
  opts: { today_iso: string; last_edited_amount: TAmountField }
): IBankStepErrors {
  const errors: IBankStepErrors = {};

  if (!values.npo) {
    errors.npo = "Select a nonprofit.";
  }

  const day = values.received_on.trim();
  if (!day) {
    errors.received_on = "Enter the date the bank received the gift.";
  } else if (!is_real_iso_date(day)) {
    errors.received_on = "Enter a valid date.";
  } else if (day > opts.today_iso) {
    errors.received_on = "Date can't be later than today.";
  }

  if (!values.reference.trim()) {
    errors.reference = "Enter the bank transfer reference.";
  }

  const derived = derive_bank_amounts(values);

  if (!values.net.trim()) {
    errors.net = "Enter the posted deposit.";
  } else if (derived.net_cents === null) {
    errors.net = "Enter a valid amount in USD.";
  } else if (derived.net_cents < 1) {
    errors.net = "Enter an amount greater than $0.00.";
  }

  if (!values.incoming_fee.trim()) {
    errors.incoming_fee = "Enter the incoming bank fee. Enter 0.00 if none.";
  } else if (derived.incoming_cents === null) {
    errors.incoming_fee = "Enter a valid fee in USD.";
  }

  if (values.gross_manual) {
    if (!values.gross.trim()) {
      errors.gross = "Enter the gross gift.";
    } else if (derived.gross_cents === null) {
      errors.gross = "Enter a valid amount in USD.";
    } else if (derived.gross_cents < 1) {
      errors.gross = "Enter an amount greater than $0.00.";
    }
  }

  // Only surface the balance error when individual inputs parsed cleanly
  if (
    !errors.net &&
    !errors.incoming_fee &&
    !errors.gross &&
    derived.net_cents !== null &&
    derived.incoming_cents !== null &&
    derived.auto_gross_cents === null
  ) {
    errors.net = "Enter a valid amount in USD.";
  } else if (
    !errors.net &&
    !errors.incoming_fee &&
    !errors.gross &&
    derived.shortage_cents !== null &&
    derived.shortage_cents > 0 &&
    derived.auto_gross_cents !== null &&
    derived.gross_cents !== null
  ) {
    const min_gross = format_usd(derived.auto_gross_cents);
    const gross_str = format_usd(derived.gross_cents);
    if (opts.last_edited_amount === "net") {
      errors.net = `Posted deposit plus Incoming bank fee (${min_gross}) can't exceed Gross gift (${gross_str}).`;
    } else if (opts.last_edited_amount === "incoming_fee") {
      errors.incoming_fee = `Incoming bank fee plus Posted deposit (${min_gross}) can't exceed Gross gift (${gross_str}).`;
    } else {
      errors.gross = `Gross gift can't be less than Posted deposit plus Incoming bank fee (${min_gross}).`;
    }
  }

  return errors;
}

export interface IDonorStepErrors {
  receipt_to?: string;
  donor_name?: string;
  donor_email?: string;
}

/**
 * validates Step 2 (`Donor & receipt`) with progressive error disclosure:
 * receipt choice has no default; donor name & email are required only when
 * sending a tax receipt, while any typed email must be valid either way.
 */
export function validate_donor_step(values: IFormValues): IDonorStepErrors {
  const errors: IDonorStepErrors = {};

  if (!values.receipt_to) {
    errors.receipt_to = "Choose whether to send the donor a tax receipt.";
  }

  const name = values.donor_name.trim();
  const email = values.donor_email.trim();

  if (values.receipt_to === "donor") {
    if (!name) {
      errors.donor_name = "Enter the donor's name.";
    } else if (name.toLowerCase() === "anonymous") {
      errors.donor_name = "Enter the donor's own name to send a tax receipt.";
    }
    if (!email) {
      errors.donor_email = "Enter the donor's email.";
    } else if (!v.safeParse(email_schema, email).success) {
      errors.donor_email = "Enter a valid email.";
    } else if (email.toLowerCase() === HOUSE_EMAIL) {
      errors.donor_email = "Enter the donor's own email to send a tax receipt.";
    }
  } else if (email && !v.safeParse(email_schema, email).success) {
    errors.donor_email = "Enter a valid email.";
  }

  return errors;
}

/** formats an ISO calendar date (`YYYY-MM-DD`) as `Nov 30, 2026` without UTC drift */
export function format_iso_day(day: string): string {
  if (!is_real_iso_date(day)) return day;
  const [y, m, d] = day.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(y!, m! - 1, d!));
}
