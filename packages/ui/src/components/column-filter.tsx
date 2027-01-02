import { Funnel } from "lucide-react";
import { useState } from "react";
import { BareIconButton } from "./bare-icon-button";
import { Menu, MenuCheckboxItem, MenuScroller, MenuSeparator } from "./menu";

export type ColumnFilterOption<T extends string = string> = {
  value: T;
  label: string;
};

type Props<T extends string> = {
  /** written as `data-filter-trigger` on the funnel, so the app can find it
   *  and hand focus to it (`FilterChips`' `fallback_focus`). */
  id: string;
  options: readonly ColumnFilterOption<T>[];
  /** the ticked values. the app owns the selection; this draws it. */
  selected: readonly T[];
  /** the top row's label: "All statuses". */
  all_label: string;
  /** the top row's box: `"mixed"` over a partial set. */
  all_state: boolean | "mixed";
  /** the top row was chosen. */
  on_all: () => void;
  /** a value row was ticked (`next` true) or unticked (`next` false). */
  on_toggle: (value: T, next: boolean) => void;
  /** the trigger's name, carrying the value: "Status filter: Failed". */
  aria_label: string;
  /** off its default: the funnel draws active. */
  active: boolean;
  /** opens no list, for a load on a screen whose ticks cannot build on the
   *  newest selection. the trigger keeps focus (`aria-disabled`).
   *  @default false */
  disabled?: boolean;
};

/** the top row's value; zag needs one unique in the menu */
const ALL = "__all";

/** a column's filter: a funnel beside the column's header label, at every
 *  width, and a list of checkbox rows under an All row.
 *  every tick applies at once through `on_toggle`, so the list stays open;
 *  Escape, Tab or a click outside closes it and focus returns to the trigger. */
export function ColumnFilter<T extends string>({
  id,
  options,
  selected,
  all_label,
  all_state,
  on_all,
  on_toggle,
  aria_label,
  active,
  disabled = false,
}: Props<T>) {
  const [open, set_open] = useState(false);
  return (
    <Menu
      trigger={
        <BareIconButton
          icon={<Funnel aria-hidden="true" />}
          size="xs"
          is_active={active}
          tip={false}
          data-filter-trigger={id}
          aria-label={aria_label}
          aria-disabled={disabled || undefined}
        />
      }
      placement="bottom-start"
      close_on_select={false}
      // a tick brings chips above the table and moves the trigger
      hold_place
      open={open}
      // disabled stops only the opening: an open list stays live, so a second
      // tick builds on the first
      onOpenChange={(next) => set_open(next && !disabled)}
    >
      <MenuCheckboxItem
        value={ALL}
        checked={all_state}
        on_checked_change={() => on_all()}
      >
        {all_label}
      </MenuCheckboxItem>
      <MenuSeparator />
      <MenuScroller>
        {options.map((o) => (
          <MenuCheckboxItem
            key={o.value}
            value={o.value}
            checked={selected.includes(o.value)}
            on_checked_change={(next) => on_toggle(o.value, next)}
          >
            {o.label}
          </MenuCheckboxItem>
        ))}
      </MenuScroller>
    </Menu>
  );
}
