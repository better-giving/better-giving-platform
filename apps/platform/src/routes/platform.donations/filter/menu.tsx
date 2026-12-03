import {
  BareIconButton,
  Button,
  Menu,
  MenuCheckboxItem,
  MenuScroller,
  MenuSeparator,
} from "@better-giving/ui";
import { ChevronDown, Filter } from "lucide-react";

export interface IOption {
  value: string;
  label: string;
}

interface IFilterMenu {
  /** "Status" or "Method": the plain trigger's text */
  name: string;
  /** which control this is, for the focus handoff after Clear filters */
  id: "status" | "method";
  options: IOption[];
  selected: string[];
  /** the top row's label and state */
  all_label: string;
  all_state: boolean | "mixed";
  on_all: () => void;
  on_toggle: (value: string, next: boolean) => void;
  /** the trigger's accessible name, carrying the value */
  aria_label: string;
  /** off the default: the header funnel fills */
  active: boolean;
  disabled: boolean;
  /** a header funnel, or under md a plain trigger showing `name` */
  trigger: "header" | "plain";
}

/**
 * a column-header filter: a trigger and a checkbox list. every tick applies at
 * once, so the list stays open; Escape, an outside click or Tab closes it and
 * focus returns to the trigger.
 */
export function FilterMenu(p: IFilterMenu) {
  return (
    <Menu
      placement="bottom-start"
      close_on_select={false}
      trigger={
        p.trigger === "header" ? (
          <BareIconButton
            data-filter-trigger={p.id}
            aria-label={p.aria_label}
            disabled={p.disabled}
            is_active={p.active}
            icon={<Filter />}
            size="xs"
            classes="max-md:hidden"
          />
        ) : (
          <Button
            data-filter-trigger={p.id}
            aria-label={p.aria_label}
            disabled={p.disabled}
            variant="secondary"
            size="sm"
            classes="md:hidden"
          >
            {p.name}
            <ChevronDown className="btn-chevron" aria-hidden />
          </Button>
        )
      }
    >
      <MenuCheckboxItem
        value="__all"
        checked={p.all_state}
        on_checked_change={() => p.on_all()}
      >
        {p.all_label}
      </MenuCheckboxItem>
      <MenuSeparator />
      <MenuScroller>
        {p.options.map((o) => (
          <MenuCheckboxItem
            key={o.value}
            value={o.value}
            checked={p.selected.includes(o.value)}
            on_checked_change={(next) => p.on_toggle(o.value, next)}
          >
            {o.label}
          </MenuCheckboxItem>
        ))}
      </MenuScroller>
    </Menu>
  );
}
