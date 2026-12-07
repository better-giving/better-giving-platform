import { useMemo, useState } from "react";

type SortDirection = "asc" | "desc";

interface ISort<T> {
  key: keyof T;
  dir: SortDirection;
}

//todo: remove custom sorter and pass sort params to the server instead
/** always sorted: `default_key` descending until a header is pressed */
export function use_sort<T>(items: T[], default_key: keyof T) {
  const [sort, set_sort] = useState<ISort<T>>({
    key: default_key,
    dir: "desc",
  });

  /** a column's direction, `null` while another column holds the sort */
  const direction_of = (key: keyof T): SortDirection | null =>
    sort.key === key ? sort.dir : null;

  /** for a `SortHeader` with `cycle="two"`, which never asks for `null` */
  const on_sort = (key: keyof T) => (next: SortDirection | null) => {
    if (next !== null) set_sort({ key, dir: next });
  };

  const sorted = useMemo(() => {
    const { key, dir } = sort;
    const gt = dir === "asc" ? 1 : -1;
    const lt = dir === "asc" ? -1 : 1;
    return [...items].sort((prev, next) => {
      if (prev[key]! > next[key]!) return gt;
      if (prev[key]! < next[key]!) return lt;
      return 0;
    });
  }, [items, sort]);

  return { sorted, direction_of, on_sort };
}
