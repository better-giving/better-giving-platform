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

export const is_segment = (x: EventTarget) =>
  x instanceof Element && x.matches(SEGMENT);

/** both dates as a `DateRangeField` inside `root` shows them. the field reports
 *  a part-typed date as an empty one, and reports a frame late: this tells the
 *  two apart, as of now. */
export function typed_dates(root: HTMLElement): [ITyped, ITyped] {
  const groups = root.querySelectorAll('[data-part="segment-group"]');
  const read = (side: Side, index: number): ITyped => {
    const value =
      root.querySelector<HTMLInputElement>(`input[name=${side}_date]`)?.value ??
      "";
    const segments = [
      ...(groups[index]?.querySelectorAll<HTMLElement>(SEGMENT) ?? []),
    ];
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
