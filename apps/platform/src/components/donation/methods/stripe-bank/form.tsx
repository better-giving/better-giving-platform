import { Form as FieldSet } from "@better-giving/ui";
import { ru } from "@/helpers/decimal";
import { TokenField } from "../../../token-field";
import { freqs_shown, usd_option } from "../../common/constants";
import { CpfToggle } from "../../common/cpf-toggle";
import { Frequency, opening_frequency } from "../../common/frequency";
import { Incrementers } from "../../common/incrementers";
import { TipField } from "../../common/tip-field";
import { tip_handlers } from "../../common/tip-handlers";
import { use_donation } from "../../context";
import { pin_bar } from "../../pin";
import { type TMethodState, to_step } from "../../types";
import { use_rhf } from "../stripe/use-rhf";

export function Form(props: TMethodState<"stripe_bank">) {
  const { don_set, don } = use_donation();

  // Never reuse a saved CAD amount or custom tip as USD.
  const rhf = use_rhf(
    props.fv?.currency.code === usd_option.code
      ? props.fv
      : {
          amount: props.fv ? "" : don.config?.prefill_amount_usd || "",
          currency: usd_option,
          frequency: opening_frequency(
            don.config?.freq_opts,
            don.config?.prefill_frequency
          ),
          tip: "",
          cover_processing_fee: false,
          tip_format: "none",
        }
  );

  const tip = tip_handlers({
    format: rhf.tip_format,
    set_value: (v) => rhf.setValue("tip", v),
    set_focus: () => rhf.setFocus("tip"),
    str: (pct) => {
      const amnt = rhf.getValues("amount");
      if (!amnt) return "";
      return ru((pct / 100) * +amnt, 2);
    },
  });

  const freqs = freqs_shown(don.config?.freq_opts);
  const pin = don.pin === true;

  const fields = (
    <>
      {freqs && (
        <Frequency
          opts={freqs}
          value={rhf.frequency.value}
          onChange={rhf.frequency.onChange}
          error={rhf.errors.frequency?.message}
        />
      )}
      <TokenField
        ref={rhf.amount.ref}
        combobox={
          <label htmlFor="amount" className="px-2.5 py-2.5 text-sm">
            {usd_option.code}
          </label>
        }
        amount={rhf.amount.value}
        places={2}
        amount_usd={0}
        on_change={(x) => rhf.amount.onChange(x)}
        error={rhf.errors.amount?.message}
        label="Donation amount"
      />
      <Incrementers
        classes="-mt-1"
        on_increment={rhf.on_increment}
        code={usd_option.code}
        rate={usd_option.rate}
        increments={don.config?.increments}
        precision={0}
      />

      {don.recipient.hide_bg_tip ? null : (
        <TipField
          classes="mt-2"
          nudge={!!rhf.amount.value}
          checked={rhf.tip_format.value !== "none"}
          checked_changed={tip.checked_changed}
          tip_format={rhf.tip_format.value}
          tip_format_changed={tip.tip_format_changed}
          custom_tip={
            rhf.tip_format.value === "custom" ? (
              <div className="relative w-full flex items-baseline">
                <span className="font-bold text-xs self-baseline text-form-primary">
                  {usd_option.code}
                </span>
                <input
                  {...rhf.register("tip")}
                  inputMode="decimal"
                  className="w-full text-sm pl-1 focus:outline-none"
                  placeholder="Enter contribution amount"
                  aria-label="Contribution amount in USD"
                  aria-invalid={!!rhf.errors.tip?.message}
                />
                <span className="right-6 text-xs text-destructive-subtle-fg text-right absolute top-1/2 -translate-y-1/2 empty:hidden">
                  {rhf.errors.tip?.message}
                </span>
              </div>
            ) : undefined
          }
        />
      )}

      <CpfToggle
        classes="mt-1 mb-4"
        checked={rhf.cpf.value}
        checked_changed={(x) => rhf.cpf.onChange(x)}
      />

      <p className="text-xs text-gray-11">
        0.8% fee, capped at $5. Saves vs. card (2.2% + $0.30).
      </p>
    </>
  );

  const continue_btn = (
    <button
      disabled={rhf.isSubmitting}
      className={`${pin ? "" : "mt-auto "}btn btn-form-primary`}
      type="submit"
    >
      Continue
    </button>
  );

  const on_submit = rhf.handleSubmit((fv) =>
    to_step("stripe_bank", fv, "donor", don_set)
  );

  if (!pin) {
    return (
      <FieldSet onSubmit={on_submit} className="flex flex-col h-full gap-y-2">
        {fields}
        {continue_btn}
      </FieldSet>
    );
  }

  return (
    <FieldSet onSubmit={on_submit} className="flex min-h-full flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-y-2 p-5 sm:p-6">
        {fields}
      </div>
      <div data-pin="" className={pin_bar}>
        {continue_btn}
      </div>
    </FieldSet>
  );
}
