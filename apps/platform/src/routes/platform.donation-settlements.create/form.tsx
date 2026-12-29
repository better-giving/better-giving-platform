import {
  Actions,
  BareIconButton,
  DateField,
  Field,
  Select,
} from "@better-giving/ui";
import { valibotResolver } from "@hookform/resolvers/valibot";
import { CheckCircle2Icon, XIcon } from "lucide-react";
import { type ChangeEvent, useEffect, useId, useRef, useState } from "react";
import type { Resolver } from "react-hook-form";
import { useController, useForm, useWatch } from "react-hook-form";
import * as v from "valibot";
import { NpoSelector } from "#/pages/shared/form-create/form/npo-selector";
import { share_count, stock_name, stock_ticker } from "@/donations/stock";
import {
  derive_bank_amounts,
  format_cents,
  format_iso_day,
  format_usd,
  HOUSE_EMAIL,
  type IBankStepErrors,
  type IDonorStepErrors,
  local_today_iso,
  type TAmountField,
  validate_bank_step,
  validate_donor_step,
} from "./bank-amounts";
import { BankStepper } from "./stepper";
import {
  FROM_LABEL,
  FROM_OPTIONS,
  type IFormValues,
  type INpoOpt,
  is_bank_method,
  type TBankStep,
  takes_pledge,
  type TFrom,
  type TReceiptTo,
} from "./types";

/** a match that names a gift takes its recipient from that gift, fund or npo alike */
const gift_decides = (o: { from: string; for_donation_id?: string }) =>
  o.from === "match" && !!o.for_donation_id?.trim();

/** a pledge names its own nonprofit and donor */
const pledge_decides = (o: { from: TFrom; pledge_id?: string }) =>
  takes_pledge(o.from) && !!o.pledge_id?.trim();

const email_rule = v.pipe(v.string(), v.email());

const npo_opt = v.custom<INpoOpt>(
  (val): val is INpoOpt =>
    val != null && typeof val === "object" && "id" in val && "name" in val,
  "Select a nonprofit"
);

/** blank is fine for legacy non-bank methods — the action substitutes the house
 * address for an untouched box. anything typed has to parse. */
const legacy_donor_email = v.optional(
  v.pipe(
    v.string(),
    v.check(
      (s) => !s.trim() || v.safeParse(email_rule, s.trim()).success,
      "Enter a valid email"
    )
  ),
  HOUSE_EMAIL
);

const legacy_fields = {
  from: v.picklist(["cheque", "daf", "stocks", "match"]),
  donor_name: v.optional(v.string(), ""),
  donor_email: legacy_donor_email,
  net: v.pipe(v.string(), v.nonEmpty("Enter a valid amount")),
  reference: v.pipe(v.string(), v.nonEmpty("Enter a reference ID")),
  for_donation_id: v.optional(v.string(), ""),
  pledge_id: v.optional(v.string(), ""),
};

const legacy_schema = v.object({ ...legacy_fields, npo: npo_opt });
const legacy_schema_gift_decides = v.object({
  ...legacy_fields,
  npo: v.optional(npo_opt),
});
const received_on = v.pipe(
  v.string(),
  v.nonEmpty("Enter the date the gift was received."),
  v.check((day) => day <= local_today_iso(), "Date can't be later than today.")
);
const legacy_schema_pledge = v.object({
  ...legacy_schema_gift_decides.entries,
  received_on,
});
const stock_fields = {
  received_on,
  stock_name,
  stock_ticker,
  stock_shares: v.pipe(
    v.string(),
    v.trim(),
    v.nonEmpty("Enter the number of shares."),
    share_count
  ),
};
const legacy_schema_stock = v.object({
  ...legacy_schema.entries,
  ...stock_fields,
});
const legacy_schema_stock_pledge = v.object({
  ...legacy_schema_pledge.entries,
  ...stock_fields,
});

const legacy_schema_for = (values: IFormValues) => {
  if (values.from === "stocks") {
    return pledge_decides(values)
      ? legacy_schema_stock_pledge
      : legacy_schema_stock;
  }
  if (pledge_decides(values)) return legacy_schema_pledge;
  return gift_decides(values) ? legacy_schema_gift_decides : legacy_schema;
};

/**
 * bank methods validate per step in `validate_bank_step` / `validate_donor_step`;
 * non-bank methods keep their single-step valibot schema untouched.
 */
const resolver: Resolver<IFormValues> = (values, ctx, opts) => {
  if (is_bank_method(values.from)) {
    return { values, errors: {} };
  }
  return valibotResolver(legacy_schema_for(values))(values, ctx, opts);
};

const sub_line = (text: string) => (
  <p className="text-xs text-gray-11 mb-2">{text}</p>
);

const sub_lines = (texts: string[]) => (
  <div className="grid gap-1 mb-2 text-xs text-gray-11">
    {texts.map((text) => (
      <p key={text}>{text}</p>
    ))}
  </div>
);

/** where staff find a pledge's id */
const PLEDGED_ON_SITE =
  "pledged on a nonprofit's own site: the Donation ID in the email that said it was coming, or on its row in Donations under the Awaiting funds status.";

interface IFormProps {
  defaults: IFormValues;
  /** a pledge was made, so the form can take one */
  has_pledges: boolean;
  initial_step?: TBankStep;
  focus_reference?: boolean;
  on_reference_focused?: () => void;
  on_clear_preview_error?: () => void;
  loading: boolean;
  /** why the last preview came back empty — a donation id or nonprofit that led nowhere */
  error: string | null;
  on_preview: (values: IFormValues) => void;
  on_close: () => void;
}

export function SettleForm({
  defaults,
  has_pledges,
  initial_step = "bank",
  focus_reference = false,
  on_reference_focused,
  on_clear_preview_error,
  loading,
  error,
  on_preview,
  on_close,
}: IFormProps) {
  const {
    register,
    handleSubmit,
    control,
    getValues,
    setValue,
    formState: { errors: legacy_errors },
  } = useForm<IFormValues>({
    resolver,
    defaultValues: defaults,
  });

  const { field: npo_field } = useController({ name: "npo", control });
  const { field: from_field } = useController({ name: "from", control });
  const { field: received_on_field } = useController({
    name: "received_on",
    control,
  });

  const from = useWatch({ control, name: "from" });
  const npo = useWatch({ control, name: "npo" });
  const net = useWatch({ control, name: "net" });
  const incoming_fee = useWatch({ control, name: "incoming_fee" });
  const gross = useWatch({ control, name: "gross" });
  const gross_manual = useWatch({ control, name: "gross_manual" });
  const received_on = useWatch({ control, name: "received_on" });
  const receipt_to = useWatch({ control, name: "receipt_to" });
  const for_donation_id = useWatch({ control, name: "for_donation_id" });

  const pledge_id = useWatch({ control, name: "pledge_id" });

  const bank = is_bank_method(from);
  const from_pledge = pledge_decides({ from, pledge_id });
  const from_gift = gift_decides({ from, for_donation_id });

  const [bank_step, set_bank_step] = useState<TBankStep>(initial_step);
  const [bank_errors, set_bank_errors] = useState<IBankStepErrors>({});
  const [donor_errors, set_donor_errors] = useState<IDonorStepErrors>({});
  const [last_edited_amount, set_last_edited_amount] =
    useState<TAmountField>("gross");

  const reference_el = useRef<HTMLInputElement | null>(null);
  const net_el = useRef<HTMLInputElement | null>(null);
  const incoming_el = useRef<HTMLInputElement | null>(null);
  const gross_el = useRef<HTMLInputElement | null>(null);
  const { ref: reference_form_ref, ...reference_reg } = register("reference");
  const { ref: net_ref, ...net_reg } = register("net");
  const { ref: incoming_ref, ...incoming_reg } = register("incoming_fee");

  const receipt_group_id = useId();
  const gross_input_id = useId();
  const intermediary_id = useId();

  useEffect(() => {
    set_bank_step(initial_step);
  }, [initial_step]);

  useEffect(() => {
    if (focus_reference && bank && bank_step === "bank") {
      reference_el.current?.focus();
      on_reference_focused?.();
    }
  }, [focus_reference, bank, bank_step, on_reference_focused]);

  const handle_from_change = (next: TFrom) => {
    const was_bank = is_bank_method(from);
    const will_be_bank = is_bank_method(next);
    from_field.onChange(next);
    set_bank_errors({});
    set_donor_errors({});
    on_clear_preview_error?.();
    if (!was_bank && will_be_bank) {
      set_bank_step("bank");
      // never carry the legacy house placeholder into a bank donor receipt field
      if (
        (getValues("donor_email") ?? "").trim().toLowerCase() === HOUSE_EMAIL
      ) {
        setValue("donor_email", "");
      }
    } else if (was_bank && !will_be_bank) {
      set_bank_step("bank");
      if (!(getValues("donor_email") ?? "").trim()) {
        setValue("donor_email", HOUSE_EMAIL);
      }
    }
  };

  const derived = derive_bank_amounts({
    net,
    incoming_fee,
    gross,
    gross_manual,
  });

  const gross_display = gross_manual
    ? gross
    : derived.auto_gross_cents !== null
      ? format_cents(derived.auto_gross_cents)
      : "";

  const focus_first_bank_error = (errs: IBankStepErrors) => {
    if (errs.reference) reference_el.current?.focus();
    else if (errs.net) net_el.current?.focus();
    else if (errs.incoming_fee) incoming_el.current?.focus();
    else if (errs.gross) gross_el.current?.focus();
  };

  const handle_bank_continue = () => {
    const current = getValues();
    const errs = validate_bank_step(current, {
      today_iso: local_today_iso(),
      last_edited_amount,
    });
    set_bank_errors(errs);
    if (Object.keys(errs).length > 0) {
      if (!errs.npo && !errs.received_on) focus_first_bank_error(errs);
      return;
    }
    on_clear_preview_error?.();
    set_bank_step("donor");
  };

  const handle_bank_preview = () => {
    const current = getValues();
    const step1_errs = validate_bank_step(current, {
      today_iso: local_today_iso(),
      last_edited_amount,
    });
    if (Object.keys(step1_errs).length > 0) {
      set_bank_errors(step1_errs);
      set_bank_step("bank");
      return;
    }
    const step2_errs = validate_donor_step(current);
    set_donor_errors(step2_errs);
    if (Object.keys(step2_errs).length > 0) return;

    const effective_gross =
      !current.gross_manual && derived.auto_gross_cents !== null
        ? format_cents(derived.auto_gross_cents)
        : current.gross;
    on_preview({ ...current, gross: effective_gross });
  };

  const on_submit = handleSubmit((values) => {
    if (!is_bank_method(values.from)) {
      // legacy valibot schemas strip bank-only keys; merge getValues() so
      // going Back from a legacy preview and switching to ACH/Wire keeps them
      on_preview({ ...getValues(), ...values });
      return;
    }
    if (bank_step === "bank") {
      handle_bank_continue();
    } else {
      handle_bank_preview();
    }
  });

  const set_receipt_choice = (choice: TReceiptTo) => {
    setValue("receipt_to", choice);
    on_clear_preview_error?.();
    set_donor_errors((prev) => ({
      ...prev,
      receipt_to: undefined,
      ...(choice === "none"
        ? {
            donor_name: undefined,
            donor_email: validate_donor_step({
              ...getValues(),
              receipt_to: "none",
            }).donor_email,
          }
        : {}),
    }));
  };

  const receipt_date_label = received_on ? format_iso_day(received_on) : "";

  return (
    <form onSubmit={on_submit} noValidate>
      <div className="p-5 sm:px-8 sm:py-6 flex flex-col gap-6 sm:gap-7">
        <div className="flex flex-col gap-3 sm:gap-3.5">
          <div className="flex items-start justify-between gap-4">
            <h3 className="text-lg font-bold text-gray-12">New settlement</h3>
            <BareIconButton
              aria-label="Close dialog"
              icon={<XIcon aria-hidden="true" />}
              size="sm"
              tip={false}
              onClick={on_close}
            />
          </div>
          {bank && (
            <BankStepper
              active={bank_step}
              on_select={(target) => {
                set_donor_errors({});
                on_clear_preview_error?.();
                set_bank_step(target);
              }}
            />
          )}
        </div>

        {/* --- Legacy non-bank single-step form (unchanged flow) --- */}
        {!bank && (
          <div className="flex flex-col gap-5">
            <Select
              ref={from_field.ref}
              label="Method"
              required
              value={from_field.value}
              onChange={handle_from_change}
              options={FROM_OPTIONS}
              option_disp={(v) => FROM_LABEL[v]}
            />

            <div>
              <NpoSelector
                label="Nonprofit"
                required={!from_gift && !from_pledge}
                value={npo_field.value}
                on_change={npo_field.onChange}
                error={
                  // an id below makes this optional, but its error stays until the
                  // next submit
                  from_gift || from_pledge
                    ? undefined
                    : legacy_errors.npo?.message
                }
              />
              {from_gift && (
                <p className="text-gray-11 text-sm mt-1">
                  Optional — the donation below decides where this goes. A gift
                  to a fund is settled across the fund&apos;s nonprofits.
                </p>
              )}
              {from_pledge && (
                <p className="text-gray-11 text-sm mt-1">
                  The pledge below decides the nonprofit and the donor.
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-5">
              <Field
                {...register("donor_name")}
                label="Donor name"
                placeholder="Anonymous"
                classes={{ input: "w-full" }}
              />

              <Field
                {...register("donor_email")}
                label="Donor email"
                type="email"
                placeholder={HOUSE_EMAIL}
                classes={{ input: "w-full" }}
                error={legacy_errors.donor_email?.message}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-5">
              <Field
                {...net_reg}
                ref={net_ref}
                label="Net amount (USD)"
                prefix="$"
                type="number"
                required
                min={0.01}
                step={0.01}
                placeholder="0.00"
                classes={{ input: "w-full figures" }}
                error={legacy_errors.net?.message}
              />

              <Field
                {...reference_reg}
                ref={reference_form_ref}
                label="Reference / Grant ID"
                required
                mono
                placeholder={
                  from === "stocks"
                    ? "e.g. Schwab transfer #123"
                    : "e.g. Fidelity deposit #123"
                }
                classes={{ input: "w-full" }}
                error={legacy_errors.reference?.message}
              />
            </div>

            {from === "stocks" && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-5">
                <Field
                  {...register("stock_name")}
                  label="Company"
                  sub={sub_line(
                    "Add the type of stock if you know it, such as common stock."
                  )}
                  required
                  placeholder="e.g. Apple Inc."
                  classes={{ container: "sm:col-span-2", input: "w-full" }}
                  error={legacy_errors.stock_name?.message}
                />

                <Field
                  {...register("stock_ticker")}
                  label="Ticker"
                  required
                  placeholder="e.g. AAPL"
                  classes={{ input: "w-full" }}
                  error={legacy_errors.stock_ticker?.message}
                />

                <Field
                  {...register("stock_shares")}
                  label="Shares received"
                  required
                  inputMode="decimal"
                  placeholder="e.g. 10.5"
                  classes={{ input: "w-full figures" }}
                  error={legacy_errors.stock_shares?.message}
                />
              </div>
            )}

            {from === "match" && (
              <Field
                {...register("for_donation_id")}
                label="For donation ID"
                sub={sub_line(
                  "The id the employer was asked to quote as Donation {id} on their payment — it's printed on the donor's donation page and in their filing-pack email. Leave empty if the payment names no donation."
                )}
                placeholder="e.g. 7c3f9a2e-..."
                classes={{ input: "w-full" }}
                error={legacy_errors.for_donation_id?.message}
              />
            )}

            {has_pledges && takes_pledge(from) && (
              <Field
                {...register("pledge_id")}
                label="Pledge donation ID"
                sub={sub_lines(
                  from === "stocks"
                    ? [
                        `For stock ${PLEDGED_ON_SITE}`,
                        "Leave empty for any other gift.",
                      ]
                    : [
                        `For an IRA gift or a cheque ${PLEDGED_ON_SITE}`,
                        "Leave empty for any other gift, and for a cheque from a donor-advised fund, foundation or business: the receipt goes to whoever pledged.",
                        "A cheque from an IRA custodian goes only on an IRA pledge.",
                        "Record a donor's own cheque once it clears.",
                      ]
                )}
                placeholder="e.g. 7c3f9a2e-..."
                classes={{ input: "w-full" }}
              />
            )}

            {(from_pledge || from === "stocks") && (
              <DateField
                name="received_on"
                label="Date received"
                sub={
                  from_pledge
                    ? sub_lines([
                        ...(from === "cheque"
                          ? [
                              "The day the cheque reached us, not the day it cleared.",
                            ]
                          : []),
                        "The donor is emailed a tax receipt with this date.",
                        "Balances use today.",
                      ])
                    : "A tax receipt, if the donor asks for one, shows this date. Balances use today."
                }
                required
                value={received_on_field.value}
                onChange={received_on_field.onChange}
                error={legacy_errors.received_on?.message}
              />
            )}

            {error && (
              <p role="alert" className="field-err text-destructive-subtle-fg">
                {error}
              </p>
            )}
          </div>
        )}

        {/* --- Bank Step 1: Bank transfer & auto-derived bank amounts --- */}
        {bank && bank_step === "bank" && (
          <>
            <div className="flex flex-col gap-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-5">
                <Select
                  ref={from_field.ref}
                  label="Method"
                  required
                  value={from_field.value}
                  onChange={handle_from_change}
                  options={FROM_OPTIONS}
                  option_disp={(v) => FROM_LABEL[v]}
                />

                <div className="min-w-0">
                  <NpoSelector
                    label="Nonprofit"
                    required
                    value={npo_field.value}
                    on_change={(picked) => {
                      npo_field.onChange(picked);
                      on_clear_preview_error?.();
                      set_bank_errors((prev) => ({ ...prev, npo: undefined }));
                    }}
                    error={bank_errors.npo}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-5 sm:gap-y-0">
                <DateField
                  name="received_on"
                  label="Date received at bank"
                  sub="Sets donor receipt date; balances use today."
                  required
                  classes="grid sm:row-span-4 sm:grid-rows-subgrid"
                  value={received_on_field.value}
                  onChange={(val) => {
                    received_on_field.onChange(val);
                    set_bank_errors((prev) => ({
                      ...prev,
                      received_on: undefined,
                    }));
                  }}
                  error={bank_errors.received_on}
                />

                <Field
                  {...reference_reg}
                  ref={(el) => {
                    reference_form_ref(el);
                    reference_el.current =
                      el instanceof HTMLInputElement ? el : null;
                  }}
                  onChange={(e: ChangeEvent<HTMLInputElement>) => {
                    reference_reg.onChange(e);
                    set_bank_errors((prev) => ({
                      ...prev,
                      reference: undefined,
                    }));
                  }}
                  label="Bank transfer reference"
                  sub={sub_line(
                    "Unique wire reference or ACH trace from the bank. Private."
                  )}
                  required
                  mono
                  placeholder="e.g. TRANSFER-401"
                  classes={{
                    container:
                      "grid sm:row-span-4 sm:grid-rows-subgrid *:contents",
                    input: "w-full",
                  }}
                  error={bank_errors.reference}
                />
              </div>
            </div>

            <div className="bg-panel rounded p-4 sm:p-5 flex flex-col gap-4 sm:gap-5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h4 className="text-base font-semibold text-gray-12">
                  Bank amounts (USD)
                </h4>
                {derived.balanced && (
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-success-subtle-fg">
                    <CheckCircle2Icon
                      aria-hidden
                      className="icon-sm text-success"
                    />
                    Balanced
                  </span>
                )}
              </div>

              <div className="flex flex-col gap-5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-5 sm:gap-y-0">
                  <Field
                    {...net_reg}
                    ref={(el) => {
                      net_ref(el);
                      net_el.current =
                        el instanceof HTMLInputElement ? el : null;
                    }}
                    onChange={(e: ChangeEvent<HTMLInputElement>) => {
                      net_reg.onChange(e);
                      set_last_edited_amount("net");
                      on_clear_preview_error?.();
                      set_bank_errors((prev) => ({
                        ...prev,
                        net: undefined,
                        gross: undefined,
                        incoming_fee: undefined,
                      }));
                    }}
                    label="Posted deposit"
                    sub={sub_line(
                      "Final amount that landed on our bank statement."
                    )}
                    prefix="$"
                    inputMode="decimal"
                    required
                    placeholder="0.00"
                    classes={{
                      container:
                        "grid sm:row-span-4 sm:grid-rows-subgrid *:contents",
                      input: "w-full figures",
                    }}
                    error={bank_errors.net}
                  />

                  <Field
                    {...incoming_reg}
                    ref={(el) => {
                      incoming_ref(el);
                      incoming_el.current =
                        el instanceof HTMLInputElement ? el : null;
                    }}
                    onChange={(e: ChangeEvent<HTMLInputElement>) => {
                      incoming_reg.onChange(e);
                      set_last_edited_amount("incoming_fee");
                      on_clear_preview_error?.();
                      set_bank_errors((prev) => ({
                        ...prev,
                        incoming_fee: undefined,
                        net: undefined,
                        gross: undefined,
                      }));
                    }}
                    label="Incoming bank fee"
                    sub={sub_line(
                      "Fee our receiving bank charged. Enter 0.00 if none."
                    )}
                    prefix="$"
                    inputMode="decimal"
                    required
                    placeholder="0.00"
                    classes={{
                      container:
                        "grid sm:row-span-4 sm:grid-rows-subgrid *:contents",
                      input: "w-full figures",
                    }}
                    error={bank_errors.incoming_fee}
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-5 sm:gap-y-0">
                  <div className="min-w-0 grid sm:row-span-4 sm:grid-rows-subgrid">
                    <div className="flex items-baseline justify-between gap-2">
                      <label
                        htmlFor={gross_input_id}
                        data-required="true"
                        className="label"
                      >
                        Gross gift
                      </label>
                      {gross_manual ? (
                        derived.auto_gross_cents !== null ? (
                          <button
                            type="button"
                            onClick={() => {
                              setValue("gross_manual", false);
                              setValue(
                                "gross",
                                format_cents(derived.auto_gross_cents!)
                              );
                              on_clear_preview_error?.();
                              set_bank_errors((prev) => ({
                                ...prev,
                                gross: undefined,
                                net: undefined,
                                incoming_fee: undefined,
                              }));
                            }}
                            className="link text-xs font-medium cursor-pointer"
                          >
                            Reset to {format_usd(derived.auto_gross_cents)}
                          </button>
                        ) : null
                      ) : (
                        <span className="badge-quiet bg-gray-4">Auto</span>
                      )}
                    </div>
                    <p
                      id={`${gross_input_id}-sub`}
                      className="text-xs text-gray-11 mb-2"
                    >
                      {gross_manual
                        ? "Full amount the donor sent. Edited from auto-sum."
                        : "Auto-filled from Posted + Incoming. Edit if donor sent more."}
                    </p>
                    <div className="field-input-container flex min-block-(--field-size) items-center-safe">
                      <span
                        aria-hidden
                        className="shrink-0 select-none whitespace-nowrap text-gray-11 ps-2.5"
                      >
                        $
                      </span>
                      <input
                        ref={gross_el}
                        id={gross_input_id}
                        name="gross"
                        type="text"
                        inputMode="decimal"
                        autoComplete="off"
                        spellCheck={false}
                        placeholder="0.00"
                        value={gross_display}
                        aria-required="true"
                        aria-invalid={!!bank_errors.gross}
                        aria-describedby={
                          bank_errors.gross
                            ? `${gross_input_id}-sub ${gross_input_id}-err`
                            : `${gross_input_id}-sub`
                        }
                        aria-errormessage={
                          bank_errors.gross
                            ? `${gross_input_id}-err`
                            : undefined
                        }
                        onChange={(e) => {
                          setValue("gross_manual", true);
                          setValue("gross", e.target.value);
                          set_last_edited_amount("gross");
                          on_clear_preview_error?.();
                          set_bank_errors((prev) => ({
                            ...prev,
                            gross: undefined,
                            net: undefined,
                            incoming_fee: undefined,
                          }));
                        }}
                        className="block min-inline-0 flex-1 border-0 bg-transparent py-2.5 ps-1 pe-2.5 outline-0 figures placeholder:text-gray-11"
                      />
                    </div>
                    <p
                      id={`${gross_input_id}-err`}
                      className="field-err mt-1 empty:hidden"
                    >
                      {bank_errors.gross}
                    </p>
                  </div>

                  <div className="min-w-0 grid sm:row-span-4 sm:grid-rows-subgrid">
                    <div className="flex items-baseline justify-between gap-2">
                      <label htmlFor={intermediary_id} className="label">
                        Intermediary deduction
                      </label>
                      <span className="badge-quiet bg-gray-4">Auto</span>
                    </div>
                    <p className="text-xs text-gray-11 mb-2">
                      Middleman bank fee in transit (Gross - Incoming - Posted).
                    </p>
                    <output
                      id={intermediary_id}
                      aria-live="polite"
                      className={`flex min-block-(--field-size) items-center gap-2 rounded border border-dashed border-hairline px-2.5 text-sm figures ${
                        derived.shortage_cents !== null &&
                        derived.shortage_cents > 0
                          ? "text-destructive-subtle-fg"
                          : derived.intermediary_cents &&
                              derived.intermediary_cents > 0
                            ? "text-gray-12"
                            : "text-gray-11"
                      }`}
                    >
                      {derived.shortage_cents !== null &&
                      derived.shortage_cents > 0 ? (
                        <span>Not calculated</span>
                      ) : (
                        <>
                          <span aria-hidden className="text-gray-11">
                            $
                          </span>
                          <span>
                            {derived.intermediary_cents !== null
                              ? format_cents(derived.intermediary_cents)
                              : "0.00"}
                          </span>
                        </>
                      )}
                    </output>
                    <p
                      aria-hidden="true"
                      className="field-err mt-1 empty:hidden"
                    />
                  </div>
                </div>
              </div>

              <div className="border-t border-hairline pt-2.5 text-xs text-gray-11 flex flex-wrap justify-between gap-x-3 gap-y-1.5">
                <span className="figures">
                  {derived.shortage_cents !== null &&
                  derived.shortage_cents > 0 &&
                  derived.net_cents !== null &&
                  derived.incoming_cents !== null &&
                  derived.auto_gross_cents !== null &&
                  derived.gross_cents !== null
                    ? `Posted ${format_usd(derived.net_cents)} + Incoming ${format_usd(derived.incoming_cents)} = ${format_usd(derived.auto_gross_cents)} (exceeds Gross ${format_usd(derived.gross_cents)})`
                    : derived.balanced &&
                        derived.net_cents !== null &&
                        derived.incoming_cents !== null &&
                        derived.gross_cents !== null
                      ? derived.intermediary_cents &&
                        derived.intermediary_cents > 0
                        ? `Posted ${format_usd(derived.net_cents)} + Incoming ${format_usd(derived.incoming_cents)} + Intermediary ${format_usd(derived.intermediary_cents)} = Gross ${format_usd(derived.gross_cents)}`
                        : `Posted ${format_usd(derived.net_cents)} + Incoming ${format_usd(derived.incoming_cents)} = Gross ${format_usd(derived.gross_cents)}`
                      : "Enter Posted deposit and Incoming bank fee to calculate Gross gift."}
                </span>
                <span>
                  {derived.shortage_cents !== null && derived.shortage_cents > 0
                    ? "Check Posted deposit, Incoming bank fee, or Gross gift"
                    : from === "wire"
                      ? "No fixed wire fee applied"
                      : "Actual bank fees only"}
                </span>
              </div>
            </div>
          </>
        )}

        {/* --- Bank Step 2: Donor & tax receipt --- */}
        {bank && bank_step === "donor" && (
          <>
            <div className="bg-panel rounded px-3.5 py-2.5 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                <span className="font-semibold text-gray-12">
                  {FROM_LABEL[from]}
                </span>
                <span className="text-gray-11">{npo?.name ?? ""}</span>
              </div>
              <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                <span className="figures font-semibold text-gray-12">
                  {derived.net_cents !== null
                    ? `${format_usd(derived.net_cents)} deposit`
                    : ""}
                </span>
                {receipt_date_label && (
                  <span className="text-xs text-gray-11">
                    Received {receipt_date_label}
                  </span>
                )}
              </div>
            </div>

            <fieldset
              aria-describedby={
                donor_errors.receipt_to
                  ? `${receipt_group_id}-sub ${receipt_group_id}-err`
                  : `${receipt_group_id}-sub`
              }
              className="m-0 min-inline-0 border-0 p-0"
            >
              <legend className="text-base font-semibold text-gray-12 p-0">
                Tax receipt
                <span
                  aria-hidden="true"
                  className="text-destructive-subtle-fg ms-0.5"
                >
                  *
                </span>
              </legend>
              <p
                id={`${receipt_group_id}-sub`}
                className="text-xs text-gray-11 mt-0.5 mb-3.5"
              >
                The nonprofit receives a gift notice with either choice.
              </p>

              <div className="flex flex-col gap-2.5">
                <label
                  htmlFor={`${receipt_group_id}-donor`}
                  className={`grid grid-cols-[auto_1fr] items-start gap-x-3 gap-y-0.5 rounded border bg-surface px-3 py-2.5 cursor-pointer [&_input]:focus-visible:outline-0 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring ${
                    receipt_to === "donor"
                      ? "border-primary ring-1 ring-primary"
                      : donor_errors.receipt_to
                        ? "border-destructive"
                        : "border-input hover:border-input-hover"
                  }`}
                >
                  <span className="radio row-span-2 mt-0.5">
                    <input
                      id={`${receipt_group_id}-donor`}
                      type="radio"
                      name={`${receipt_group_id}-receipt`}
                      value="donor"
                      checked={receipt_to === "donor"}
                      aria-invalid={!!donor_errors.receipt_to}
                      onChange={() => set_receipt_choice("donor")}
                    />
                  </span>
                  <span className="text-sm font-medium text-gray-12">
                    Send tax receipt to named donor
                  </span>
                  <span className="text-xs text-gray-11">
                    Verified direct gift from this person or organization.
                    Requires donor name and email.
                  </span>
                </label>

                <label
                  htmlFor={`${receipt_group_id}-none`}
                  className={`grid grid-cols-[auto_1fr] items-start gap-x-3 gap-y-0.5 rounded border bg-surface px-3 py-2.5 cursor-pointer [&_input]:focus-visible:outline-0 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring ${
                    receipt_to === "none"
                      ? "border-primary ring-1 ring-primary"
                      : donor_errors.receipt_to
                        ? "border-destructive"
                        : "border-input hover:border-input-hover"
                  }`}
                >
                  <span className="radio row-span-2 mt-0.5">
                    <input
                      id={`${receipt_group_id}-none`}
                      type="radio"
                      name={`${receipt_group_id}-receipt`}
                      value="none"
                      checked={receipt_to === "none"}
                      aria-invalid={!!donor_errors.receipt_to}
                      onChange={() => set_receipt_choice("none")}
                    />
                  </span>
                  <span className="text-sm font-medium text-gray-12">
                    Do not send a tax receipt
                  </span>
                  <span className="text-xs text-gray-11">
                    Donor-advised fund (DAF), charity grant, employer match,
                    retirement (IRA) transfer, or needs finance review.
                  </span>
                </label>
              </div>

              {donor_errors.receipt_to && (
                <p id={`${receipt_group_id}-err`} className="field-err mt-2">
                  {donor_errors.receipt_to}
                </p>
              )}
            </fieldset>

            <div className="flex flex-col gap-3.5">
              <div>
                <h4 className="text-base font-semibold text-gray-12">
                  Donor details
                </h4>
                <p className="text-xs text-gray-11 mt-0.5">
                  {receipt_to === "donor"
                    ? `Actual person or organization giving the gift. Used on the tax receipt${receipt_date_label ? `, dated ${receipt_date_label}` : ""}.`
                    : receipt_to === "none"
                      ? "Optional record of the actual person or organization giving the gift. No donor email will be sent."
                      : "Actual person or organization giving the gift. Required if sending a tax receipt; optional otherwise."}
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-5">
                <Field
                  {...register("donor_name", {
                    onChange: () =>
                      set_donor_errors((prev) => ({
                        ...prev,
                        donor_name: undefined,
                      })),
                  })}
                  label="Donor name"
                  required={
                    receipt_to === "donor"
                      ? true
                      : receipt_to === "none"
                        ? false
                        : undefined
                  }
                  placeholder={
                    receipt_to === "donor" ? "Example Foundation" : "Anonymous"
                  }
                  classes={{ input: "w-full" }}
                  error={donor_errors.donor_name}
                />

                <Field
                  {...register("donor_email", {
                    onChange: () =>
                      set_donor_errors((prev) => ({
                        ...prev,
                        donor_email: undefined,
                      })),
                  })}
                  label="Donor email"
                  type="email"
                  required={
                    receipt_to === "donor"
                      ? true
                      : receipt_to === "none"
                        ? false
                        : undefined
                  }
                  placeholder="donor@example.org"
                  classes={{ input: "w-full" }}
                  error={donor_errors.donor_email}
                />
              </div>
            </div>

            {error && (
              <p role="alert" className="field-err text-destructive-subtle-fg">
                {error}
              </p>
            )}
          </>
        )}
      </div>

      <Actions band>
        {bank && bank_step === "donor" ? (
          <>
            <button
              type="button"
              onClick={() => {
                set_donor_errors({});
                on_clear_preview_error?.();
                set_bank_step("bank");
              }}
              className="btn-secondary btn"
            >
              Back
            </button>
            <button
              type="submit"
              disabled={loading}
              className="btn btn-primary"
            >
              {loading ? "Loading..." : "Preview"}
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={on_close}
              className="btn-secondary btn"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading}
              className="btn btn-primary"
            >
              {bank ? "Continue" : loading ? "Loading..." : "Preview"}
            </button>
          </>
        )}
      </Actions>
    </form>
  );
}
