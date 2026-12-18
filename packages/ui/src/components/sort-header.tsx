import { ArrowDown, ArrowUp, ChevronsUpDown } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

export type SortDirection = "asc" | "desc";

type Props = {
  /** this column's sort: `null` while the table is sorted by another column,
   *  or by none. */
  direction: SortDirection | null;
  /** a press asks for the next step of the cycle: none, `first_direction`,
   *  the opposite, none again (`cycle="two"` never asks for `null`). the app
   *  sorts the rows, resets every other column to `null` and passes
   *  `direction` back. */
  on_sort: (next: SortDirection | null) => void;
  /** the first press's direction: `"desc"` for a column read newest or
   *  largest first. @default "asc" */
  first_direction?: SortDirection;
  /** `"two"` for a table that is always sorted: a press goes `first_direction`,
   *  then the opposite, then back, and `on_sort` never gets `null`.
   *  @default "three" */
  cycle?: "three" | "two";
  /** `"end"` for a figure column: the mark goes before the label, so the
   *  label's end lines up with the figures under it. @default "start" */
  align?: "start" | "end";
  /** a load is in flight: the button keeps focus (`aria-disabled`) and a
   *  press does nothing. @default false */
  disabled?: boolean;
  /** the column's label, also read in the announcement. */
  children: string;
};

/** the header cell's `aria-sort` for a column's direction. only the sorted
 *  column's `th` carries it. */
export function aria_sort(
  direction: SortDirection | null
): "ascending" | "descending" | undefined {
  if (direction === null) return undefined;
  return direction === "asc" ? "ascending" : "descending";
}

const opposite = (d: SortDirection): SortDirection =>
  d === "asc" ? "desc" : "asc";

const next_of = (
  direction: SortDirection | null,
  first: SortDirection,
  cycle: "three" | "two"
): SortDirection | null => {
  if (direction === null) return first;
  if (cycle === "two") return opposite(direction);
  return direction === first ? opposite(first) : null;
};

/** full literal class strings, never composed: tailwind v4 is a jit over
 *  source text. the sorted ink keys off the cell's `aria-sort`, so a sorted
 *  look always has the sorted semantics under it. the hit area runs 12px
 *  above and below, over the table's cell padding; 4px at the sides. the funnel
 *  takes the last 2px of that extension with a fine pointer. on touchscreens
 *  its wider target needs a 20px gap to clear the sort mark.
 *  top-aligned in its line: with the mark first (align end) the box's
 *  baseline is the mark's bottom edge, which would lift the button off the
 *  other headers' line. */
const button_class = [
  "relative inline-flex cursor-pointer items-start gap-1 rounded align-top text-start text-sm font-medium text-gray-11 transition-colors duration-fast",
  "after:absolute after:-inset-x-1 after:-inset-y-3",
  "md:pointer-coarse:has-[~_button[data-filter-trigger]]:me-3",
  "data-[align=end]:text-end",
  "[th:is([aria-sort=ascending],[aria-sort=descending])_&]:text-accent-11",
  "hover:not-aria-disabled:text-gray-12 [th:is([aria-sort=ascending],[aria-sort=descending])_&]:hover:not-aria-disabled:text-accent-12",
  "active:not-aria-disabled:text-gray-12 [th:is([aria-sort=ascending],[aria-sort=descending])_&]:active:not-aria-disabled:text-accent-12 active:not-aria-disabled:translate-y-px",
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
  "aria-disabled:cursor-not-allowed aria-disabled:opacity-60",
].join(" ");
/** one line tall, so a wrapped label keeps the mark on its first line; the
 *  glyph is drawn 12px wide and centred in that box */
const mark_class = "flex-none inline-3 block-[1lh]";

const said_of = (label: string, d: SortDirection | null) =>
  d === null
    ? "Sort cleared"
    : `Sorted by ${label}, ${d === "asc" ? "ascending" : "descending"}`;

/** a sortable column's header: one native button holding the label and a
 *  12px mark (chevrons while unsorted, an arrow sorted), and beside it an
 *  empty status region that says the new sort once a press has landed. put
 *  it in a `th` whose `aria-sort` is `aria_sort(direction)`. it names that
 *  `th` by the label (`aria-labelledby`), so leave the `th` without
 *  `aria-label`/`aria-labelledby`: one that has either keeps its own, and the
 *  status text can then join its name. a column that cannot be sorted keeps
 *  its plain text header. */
export function SortHeader({
  direction,
  on_sort,
  first_direction = "asc",
  cycle = "three",
  align = "start",
  disabled = false,
  children,
}: Props) {
  // the direction a press asked for; announced once `direction` arrives at it,
  // so an app that sorts after a navigation is heard when the rows land
  const [asked, set_asked] = useState<{ d: SortDirection | null } | null>(null);
  const [seen, set_seen] = useState(direction);
  if (seen !== direction) {
    set_seen(direction);
    // another column took the sort: this one's last words no longer hold
    if (asked && asked.d !== direction) set_asked(null);
  }
  const said =
    asked && asked.d === direction ? said_of(children, direction) : "";

  // a cleared column's direction stays null when another column takes the
  // sort, so its props never change: the header row's aria-sort is the signal
  const button = useRef<HTMLButtonElement>(null);
  const said_cleared = said !== "" && direction === null;
  useEffect(() => {
    const own = button.current?.closest("th");
    const row = own?.closest("tr");
    if (!said_cleared || !row) return;
    const observer = new MutationObserver(() => {
      const sorted = row.querySelector(
        "th:is([aria-sort=ascending],[aria-sort=descending])"
      );
      if (sorted && sorted !== own) set_asked(null);
    });
    observer.observe(row, {
      subtree: true,
      attributeFilter: ["aria-sort"],
    });
    return () => observer.disconnect();
  }, [said_cleared]);

  // the status region sits in the th, so its words would join the column
  // header's name; the th is named by the label span alone instead
  const label_id = useId();
  useEffect(() => {
    const th = button.current?.closest("th");
    if (
      !th ||
      th.hasAttribute("aria-labelledby") ||
      th.hasAttribute("aria-label")
    )
      return;
    th.setAttribute("aria-labelledby", label_id);
    return () => th.removeAttribute("aria-labelledby");
  }, [label_id]);

  const Mark =
    direction === null
      ? ChevronsUpDown
      : direction === "asc"
        ? ArrowUp
        : ArrowDown;
  const mark = <Mark aria-hidden="true" className={mark_class} />;
  return (
    <>
      <button
        ref={button}
        type="button"
        className={button_class}
        data-direction={direction ?? undefined}
        data-align={align === "end" ? "end" : undefined}
        aria-disabled={disabled || undefined}
        onClick={() => {
          if (disabled) return;
          const next = next_of(direction, first_direction, cycle);
          set_asked({ d: next });
          on_sort(next);
        }}
      >
        {align === "end" && mark}
        <span id={label_id}>{children}</span>
        {align === "start" && mark}
      </button>
      <span role="status" className="sr-only">
        {said}
      </span>
    </>
  );
}
