import { useMemo } from "react";

interface Args<T> {
  /** the rows the current query produced */
  items: readonly T[];
  /** what is selected right now, in the caller's terms */
  selected: readonly T[];
  key: (v: T) => string;
}

/**
 * the rows to draw, with every selected item among them: a selection the query
 * did not match stays in the popup, where it can be seen and taken off.
 */
export function use_rows<T>({ items, selected, key }: Args<T>) {
  return useMemo(() => {
    const seen = new Set(items.map(key));
    const rows = [...items];
    for (const v of selected) {
      const k = key(v);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      rows.push(v);
    }
    return rows;
  }, [items, selected, key]);
}
