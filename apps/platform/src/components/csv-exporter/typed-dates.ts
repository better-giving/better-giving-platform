export type Side = "start" | "end";

interface ITyped {
  side: Side;
  /** ISO `YYYY-MM-DD`; empty while the date is empty or part-typed */
  value: string;
  /** the first segment still to fill of a part-typed date; null when the date
   *  is whole or empty */
  unfinished: HTMLElement | null;
  /** the date's month */
  first: HTMLElement | null;
}

const SEGMENT = "[role=spinbutton]";

export const is_segment = (x: EventTarget): x is HTMLElement =>
  x instanceof HTMLElement && x.matches(SEGMENT);

/** the segment after `at`, across both dates; null after the last */
export const next_segment = (at: HTMLElement, root: HTMLElement | null) => {
  const all = [...(root?.querySelectorAll<HTMLElement>(SEGMENT) ?? [])];
  return all[all.indexOf(at) + 1] ?? null;
};

/** both dates as a `DateRangeField` inside `root` shows them. what the field
 *  reports differs: a part-typed date is an empty one, day 31 typed in april is
 *  `04-31` though it shows 04/30, and each report comes a frame late. */
export function typed_dates(root: HTMLElement): [ITyped, ITyped] {
  const groups = root.querySelectorAll('[data-part="segment-group"]');
  const read = (side: Side, index: number): ITyped => {
    const segments = [
      ...(groups[index]?.querySelectorAll<HTMLElement>(SEGMENT) ?? []),
    ];
    const text = (type: string) =>
      segments.find((s) => s.dataset.type === type)?.textContent ?? "";
    const typed = `${text("year")}-${text("month")}-${text("day")}`;
    const value = /^\d{4}-\d{2}-\d{2}$/.test(typed) ? typed : "";
    const empty = segments.filter((s) =>
      s.hasAttribute("data-placeholder-shown")
    );
    const part_typed = !value && empty.length < segments.length;
    return {
      side,
      value,
      // no empty segment: the last one, the year, is short of its digits
      unfinished: part_typed ? (empty[0] ?? segments.at(-1) ?? null) : null,
      first: segments[0] ?? null,
    };
  };
  return [read("start", 0), read("end", 1)];
}
