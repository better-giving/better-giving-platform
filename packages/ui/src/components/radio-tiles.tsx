import { Radio, RadioGroup } from "@ui-sdk/react/radio";
import { Check } from "lucide-react";
import { type ReactNode, useId } from "react";

export interface ITile<T extends string> {
  value: T;
  label: ReactNode;
  /** a second, muted line under the label */
  description?: ReactNode;
  /** leads the label */
  icon?: ReactNode;
  disabled?: boolean;
}

interface Props<T extends string> {
  items: ITile<T>[];
  value?: T;
  defaultValue?: T;
  onValueChange?: (value: T) => void;
  /** the group's name, read before each option */
  label: ReactNode;
  /** keeps `label` as the accessible name without drawing it, where a heading
   * above the group already says the same thing */
  hideLabel?: boolean;
  /** two tiles per row from `sm` up, stacked below it */
  columns?: 1 | 2;
  /** outer placement only — width, margin */
  className?: string;
}

// the label keeps its resting ink when checked: the fill, border and check
// carry the state, and `--primary` on `--secondary-active` has no ledger entry.
const tile_item =
  "group relative flex cursor-pointer items-center gap-3 rounded border border-gray-7 p-4 transition-colors hover:not-data-disabled:border-primary has-data-checked:border-primary has-data-checked:not-data-disabled:bg-secondary-active data-disabled:cursor-default data-disabled:bg-gray-3 data-disabled:text-gray-11 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring";

/** a bordered card per option, text and an optional icon, no picture. the
 *  registry's `radio-card` needs a 4:3 cover, which these choices don't have,
 *  so this stays local until the registry carries a text-only tile. */
export function RadioTiles<T extends string>({
  items,
  value,
  defaultValue,
  onValueChange,
  label,
  hideLabel = false,
  columns = 1,
  className = "",
}: Props<T>) {
  const id = useId();
  return (
    <div className={className}>
      <div id={`${id}-label`} className={hideLabel ? "sr-only" : "label mb-2"}>
        {label}
      </div>
      <RadioGroup
        aria-labelledby={`${id}-label`}
        value={value}
        defaultValue={defaultValue}
        // null only when nothing is checked, which a click or arrow key never causes
        onValueChange={
          onValueChange && ((next) => next !== null && onValueChange(next as T))
        }
        className={`grid gap-3 ${columns === 2 ? "sm:grid-cols-2" : ""}`}
      >
        {items.map((it, i) => (
          <label
            key={it.value}
            data-disabled={it.disabled ? "" : undefined}
            className={tile_item}
          >
            {it.icon}
            <span className="grid flex-1 gap-1">
              <span id={`${id}-${i}-name`} className="text-sm font-medium">
                {it.label}
              </span>
              {it.description && (
                <span id={`${id}-${i}-desc`} className="text-sm text-gray-11">
                  {it.description}
                </span>
              )}
            </span>
            <Check
              aria-hidden
              className="icon-xl shrink-0 text-transparent group-has-data-checked:text-primary"
            />
            {/* named by the option alone, not by all of the tile's text, with
                the description read after it */}
            <Radio
              value={it.value}
              disabled={it.disabled}
              aria-labelledby={`${id}-${i}-name`}
              aria-describedby={it.description ? `${id}-${i}-desc` : undefined}
              className="sr-only"
            />
          </label>
        ))}
      </RadioGroup>
    </div>
  );
}
