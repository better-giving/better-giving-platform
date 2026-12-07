import { useMemo, useState } from "react";

type SortDirection = "asc" | "desc";

interface ISort<T> {
  key: keyof T;
  dir: SortDirection;
}

//todo: remove custom sorter and pass sort params to the server instead
/** `default_key` descending is the order while no column holds the sort */
export function use_sort<T>(items: T[], default_key: keyof T) {
  const [sort, set_sort] = useState<ISort<T> | null>(null);

  /** a column's direction, `null` while another column or none holds the sort */
  const direction_of = (key: keyof T): SortDirection | null =>
    sort?.key === key ? sort.dir : null;

  /** `next` null is a cleared sort: back to the default order */
  const on_sort = (key: keyof T) => (next: SortDirection | null) =>
    set_sort(next === null ? null : { key, dir: next });

  const sorted = useMemo(() => {
    const { key, dir } = sort ?? { key: default_key, dir: "desc" as const };
    const gt = dir === "asc" ? 1 : -1;
    const lt = dir === "asc" ? -1 : 1;
    return [...items].sort((prev, next) => {
      if (prev[key]! > next[key]!) return gt;
      if (prev[key]! < next[key]!) return lt;
      return 0;
    });
  }, [items, sort, default_key]);

  return { sorted, direction_of, on_sort };
}
