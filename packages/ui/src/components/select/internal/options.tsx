import {
  ComboboxItem,
  ComboboxItemIndicator,
  ComboboxList,
} from "@ui-sdk/react/combobox";
import type { ReactNode } from "react";
import { option_cls } from "../classes";

interface IOptions<T> {
  items: readonly T[];
  item_key: (v: T) => string;
  item_text: (v: T) => string;
  render: (v: T) => ReactNode;
  /** drawn on the selected rows only */
  indicator?: ReactNode;
  classes?: string;
}

/**
 * the listbox and its rows, for the two comboboxes. a listbox may hold only
 * options, so a popup's action bar and status line go beside this, not in it.
 */
export function Options<T>(p: IOptions<T>) {
  return (
    <ComboboxList className="outline-none">
      {p.items.map((v) => (
        <ComboboxItem<T>
          key={p.item_key(v)}
          value={v}
          label={p.item_text(v)}
          className={`${option_cls} ${p.classes ?? ""}`}
        >
          {p.render(v)}
          {p.indicator && (
            <ComboboxItemIndicator className="ml-auto shrink-0">
              {p.indicator}
            </ComboboxItemIndicator>
          )}
        </ComboboxItem>
      ))}
    </ComboboxList>
  );
}
