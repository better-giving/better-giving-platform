import type { ReactNode } from "react";

/** one fact: a term and its value, and the action that edits or copies it. */
export type DescriptionItem = {
  /** what the fact is: "Receipt email". */
  term: string;
  /** the fact. `undefined`, `null` and `""` read as `empty_label`. */
  value?: ReactNode;
  /** at the value's end, on its first line: a `BareIconButton` to copy, or a
   *  `TextButton` to edit ("Edit", "Add"). name it for its row. */
  action?: ReactNode;
  /** the value in the mono face: an id, a key, a reference. */
  mono?: boolean;
};

type Props = {
  items: DescriptionItem[];
  /** `1`: a ruled row of term and value. `2`: two columns from 768px, one
   *  below, the term over the value, no rules. @default 1 */
  columns?: 1 | 2;
  /** what a value that is empty reads as. @default "Not set" */
  empty_label?: string;
  /** appended last, on the `<dl>`. */
  classes?: string;
};

const blank = (v: ReactNode) => v === undefined || v === null || v === "";

/** full literal class strings, never composed: tailwind v4 is a jit over
 *  source text. the ruled row: a 10rem term column and the value from 640px,
 *  stacked 4px apart under it, 12px of padding above and below and a hairline between rows, the
 *  first with none above and the last none below. `align-content: start` keeps
 *  the term and value at the top when a grid neighbour is taller. */
const row_ruled =
  "grid grid-cols-[minmax(0,1fr)] [align-content:start] gap-1 border-bs border-hairline py-3 first:border-bs-0 first:pbs-0 last:pbe-0 sm:grid-cols-[10rem_minmax(0,1fr)] sm:gap-6";
/** the two-column row: the term over the value, no rule and no padding, the
 *  columns' own gap between rows */
const row_cols = "grid grid-cols-[minmax(0,1fr)] [align-content:start] gap-1";

/** key-value facts for one item, a gift or a payout, in a real `<dl>`: each
 *  row is a `div` holding one `dt` and one `dd`. */
export function DescriptionList({
  items,
  columns = 1,
  empty_label = "Not set",
  classes = "",
}: Props) {
  const cols = columns === 2;
  return (
    <dl
      className={`m-0 text-sm ${cols ? "grid gap-x-10 gap-y-5 md:grid-cols-2" : ""} ${classes}`}
    >
      {items.map((item, i) => {
        const empty = blank(item.value);
        return (
          // by position: two facts may share a term
          <div key={i} className={cols ? row_cols : row_ruled}>
            <dt className="m-0 font-medium text-gray-11">{item.term}</dt>
            <dd className="m-0 flex min-inline-0 items-start gap-3 text-gray-12">
              <span
                className={`min-inline-0 flex-1 wrap-anywhere ${item.mono ? "font-mono" : ""} ${empty ? "text-gray-11" : ""}`}
              >
                {empty ? empty_label : item.value}
              </span>
              {item.action !== undefined && item.action !== null && (
                <span className="flex block-[1lh] flex-none items-center-safe">
                  {item.action}
                </span>
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
