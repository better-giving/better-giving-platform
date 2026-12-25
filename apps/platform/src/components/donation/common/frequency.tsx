import { Radio, RadioGroup } from "@ui-sdk/react/radio";
import { useId } from "react";
import type { TFrequency } from "@/schemas";
import { freqs_default, freqs_shown } from "./constants";

const opt_style =
  "text-sm rounded px-4 py-2 border border-gray-7 hover:not-data-checked:border-gray-8 flex items-center justify-center @md/frequency:justify-start hover:not-data-checked:bg-(--form-secondary) data-checked:bg-(--form-primary) data-checked:text-primary-fg data-checked:border-none focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2 select-none";

const freqs_disp = {
  "one-time": "once",
  weekly: "weekly",
  monthly: "monthly",
  annual: "annually",
} as const;

export function opening_frequency(
  freq_opts: TFrequency[] | undefined,
  requested: TFrequency | undefined
): TFrequency {
  const shown = freqs_shown(freq_opts) ?? ["one-time"];
  if (requested && shown.includes(requested)) return requested;
  return shown[0];
}

interface Props {
  opts: TFrequency[] | undefined;
  value: TFrequency;
  onChange: (freq: TFrequency) => void;
  error?: string;
}
export function Frequency({
  value,
  onChange,
  error,
  opts = freqs_default,
}: Props) {
  const label_id = useId();
  return (
    <div className="@container/frequency">
      <span id={label_id} className="mb-1 label">
        Frequency <span className="text-destructive-subtle-fg">*</span>
      </span>
      <RadioGroup
        aria-labelledby={label_id}
        value={value}
        onValueChange={(next) => onChange(next as TFrequency)}
        className="grid grid-cols-2 gap-2 @md/frequency:flex"
      >
        {opts.map((f) => (
          <Radio key={f} value={f} className={opt_style}>
            Give {freqs_disp[f]}
          </Radio>
        ))}
      </RadioGroup>
      {error && <p className="field-err text-left mt-1">{error}</p>}
      <p className="text-gray-11 text-sm my-2">
        <span className="font-medium text-sm">Recurring donations</span> help
        nonprofits focus on mission and long-term impact, not fundraising.
        Cancel anytime.
      </p>
    </div>
  );
}
