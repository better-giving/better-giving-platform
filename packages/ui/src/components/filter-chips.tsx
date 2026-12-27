import { X } from "lucide-react";
import { useEffect, useRef } from "react";
import { BareIconButton } from "./bare-icon-button";
import { TextButton } from "./text-button";

/** a removable chip of an active filter; `filter_chips` in
 *  `helpers/filter-params.ts` derives them. */
export type FilterChip = {
  group: string;
  /** the value its × removes; `null` on a collapsed or All chip, which resets
   *  its whole group. */
  value: string | null;
  label: string;
  /** "Status:", on the first chip of each group. */
  prefix?: string;
  /** what the × is named for: "Remove filter: {name}". */
  name: string;
};

type Props = {
  chips: FilterChip[];
  /** the × of `chips[index]`: the app drops that value (or resets the group
   *  when `value` is null). */
  on_remove: (index: number) => void;
  /** every filter back to its default. */
  on_clear: () => void;
  /** the group's accessible name. @default "Active filters" */
  label?: string;
  /** a filter's control in the page, like the funnel in a column's header, for
   *  focus once no chip or Clear filters is left. */
  fallback_focus: () => HTMLElement | null;
  /** appended last, on the group. */
  classes?: string;
};

/** full literal class strings, never composed: tailwind v4 is a jit over
 *  source text. the tag look: a rounded rectangle, never a pill, so a chip
 *  does not read as a status badge in the table under it. a value wider than
 *  the row wraps, its × beside the first line. */
const chip_class =
  "inline-flex min-block-7 items-start gap-2 rounded border border-hairline bg-gray-3 py-0.75 ps-3 pe-2 text-sm font-medium wrap-anywhere text-gray-12";

/** the active filters as removable chips, then Clear filters. renders nothing
 *  while every filter is on its default. */
export function FilterChips({
  chips,
  on_remove,
  on_clear,
  label = "Active filters",
  fallback_focus,
  classes = "",
}: Props) {
  const root = useRef<HTMLDivElement>(null);
  const chip_key = chips.map((c) => `${c.group}:${c.value}`).join("|");

  // a × removes its own chip, which would drop focus to the body: it goes to
  // the × that takes that place, else Clear filters, else the filter control.
  // the target only exists once the app's new chips render, so the move waits
  // for the chip list to change. that next change runs the move only if the
  // pressed × is gone and focus is on the page; otherwise it is dropped, so a
  // × that changed no chip, or a reader who moved focus before a slow apply,
  // keeps focus where it is: a later change from elsewhere must not pull
  // focus away
  const pending_focus = useRef<{ at: number; from: HTMLElement } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the chips change
  useEffect(() => {
    const pending = pending_focus.current;
    if (pending === null) return;
    pending_focus.current = null;
    const active = document.activeElement;
    if (pending.from.isConnected || (active && active !== document.body))
      return;
    const at = pending.at;
    const el = root.current;
    (
      el?.querySelectorAll<HTMLElement>("[data-chip-remove]")[at] ??
      el?.querySelector<HTMLElement>("[data-clear]") ??
      fallback_focus()
    )?.focus();
  }, [chip_key]);

  if (chips.length === 0) return null;

  const remove = (i: number, from: HTMLElement) => {
    pending_focus.current = { at: i, from };
    on_remove(i);
  };
  // Clear filters removes itself once the defaults land: focus goes first
  const clear = () => {
    fallback_focus()?.focus();
    on_clear();
  };

  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset groups form controls, not removable chips
    <div
      ref={root}
      role="group"
      aria-label={label}
      className={`flex flex-wrap items-center-safe gap-2 ${classes}`}
    >
      {chips.map((c, i) => (
        <span key={`${c.group}:${c.value}`} className={chip_class}>
          <span>
            {c.prefix && (
              <span className="font-normal text-gray-11">{c.prefix} </span>
            )}
            {c.label}
          </span>
          <BareIconButton
            data-chip-remove=""
            aria-label={`Remove filter: ${c.name}`}
            icon={<X aria-hidden="true" />}
            size="xs"
            tip={false}
            classes="mbs-1"
            onClick={(e) => remove(i, e.currentTarget)}
          />
        </span>
      ))}
      <TextButton data-clear="" tone="primary" size="sm" onClick={clear}>
        Clear filters
      </TextButton>
    </div>
  );
}
