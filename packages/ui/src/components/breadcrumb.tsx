import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { Link, type LinkProps } from "react-router";

/** a step on the way to the page: `to` renders react-router's `Link`, `href`
 *  a plain `<a>`. the last crumb is the page itself and takes neither. */
export type Crumb =
  | { label: string; to: LinkProps["to"]; href?: never }
  | { label: string; href: string; to?: never }
  | { label: string; to?: never; href?: never };

const crumb_link =
  "rounded text-gray-11 transition-[color,scale] duration-fast hover:text-gray-12 active:scale-[.97] active:text-gray-12 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/** the trail of pages above this one, in a `<nav aria-label="Breadcrumb">`:
 *  links in gray-11 between 14px chevrons, the current page last as plain
 *  gray-12 semibold text with `aria-current="page"`, cut with an ellipsis
 *  when the row runs out of room.
 *
 *  With `heading` the trail is a page's title: `items` holds only the pages
 *  above, and the last item is `heading`, the page's own `h1`, at the same
 *  14px, semibold, in the body face. The row wraps instead of clipping and
 *  nothing folds or is cut: a long current name wraps hanging under its own
 *  first word, and a parent keeps its width on the first line (wrapping
 *  inside its link only when it is wider than the line). */
export function Breadcrumb({
  items,
  heading,
  label = "Breadcrumb",
  classes = "",
}: {
  items: Crumb[];
  /** the current page's heading, drawn as the last item at 14px, weight 600,
   *  in the body face and `--gray-12`, with no ellipsis or nowrap: the
   *  caller's `h1` (and a status beside it), which carries
   *  `aria-current="page"`. `items` then holds only the parents. */
  heading?: ReactNode;
  /** the `<nav>`'s name. @default "Breadcrumb" */
  label?: string;
  /** appended last, on the `<nav>`. */
  classes?: string;
}) {
  // null, false and "" draw nothing, so `heading={cond && <h1 />}` is absent
  const titled =
    heading !== undefined &&
    heading !== null &&
    heading !== false &&
    heading !== "";
  return (
    <nav aria-label={label} className={`min-inline-0 ${classes}`}>
      {/* the ellipsis needs the clip; the padding gives the links' ring,
          2px out, room inside it, and the margin takes the padding back.
          a heading wraps instead, so nothing clips and the ring needs none */}
      <ol
        className={
          titled
            ? "flex min-inline-0 flex-wrap [align-items:first_baseline] gap-x-2 gap-y-1 text-sm"
            : "-m-1 flex min-inline-0 items-center-safe gap-1 overflow-clip p-1 text-sm"
        }
      >
        {items.map((c, i) => {
          const last = !titled && i === items.length - 1;
          const inner = titled
            ? "flex min-inline-0 max-inline-full shrink-0 items-start gap-2"
            : `flex min-inline-0 items-start gap-1 ${last ? "" : "shrink-0"}`;
          const link_class = titled
            ? `${crumb_link} min-inline-0 wrap-anywhere`
            : `${crumb_link} whitespace-nowrap`;
          return (
            // by position: two crumbs may share a label
            <li key={i} className={inner}>
              {last ? (
                <span
                  aria-current="page"
                  className="min-inline-0 overflow-clip text-ellipsis whitespace-nowrap font-semibold text-gray-12"
                >
                  {c.label}
                </span>
              ) : c.to !== undefined ? (
                <Link to={c.to} className={link_class}>
                  {c.label}
                </Link>
              ) : c.href !== undefined ? (
                <a href={c.href} className={link_class}>
                  {c.label}
                </a>
              ) : (
                <span
                  className={`text-gray-11 ${titled ? "min-inline-0 wrap-anywhere" : "whitespace-nowrap"}`}
                >
                  {c.label}
                </span>
              )}
              {!last && (
                <ChevronRight
                  aria-hidden="true"
                  className="mbs-[calc(0.5lh-var(--spacing)*1.75)] size-3.5 shrink-0 text-gray-11 rtl:-scale-x-100"
                />
              )}
            </li>
          );
        })}
        {titled && (
          <li className="block min-inline-0 flex-[1_1_8rem] font-body text-sm font-semibold wrap-anywhere text-gray-12 [&_h1]:[font:inherit] [&_h1]:[text-wrap:wrap]">
            {heading}
          </li>
        )}
      </ol>
    </nav>
  );
}
