import { ArrowLeft, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { Link, type LinkProps } from "react-router";
import { Avatar } from "./avatar";
import { Button } from "./button";
import { Menu } from "./menu";

/** full literal class strings, never composed: tailwind v4 is a jit over
 *  source text. 4rem tall on the page fill with a hairline under it, 40px in,
 *  12px under 768px, where a button in the bar takes 16px of padding. */
const bar_class = [
  "relative flex block-16 min-inline-0 items-center-safe gap-3 border-be border-hairline bg-background px-10 text-gray-12",
  "max-md:gap-2 max-md:px-3 max-md:[&_.btn:not(.btn-icon)]:px-4",
].join(" ");
const title_class =
  "min-inline-0 overflow-clip text-ellipsis whitespace-nowrap font-display text-lg font-bold tracking-tight";

/** who is signed in: the avatar button that opens the account menu */
export type Account = {
  name: string;
  /** a photo; the initials show while it loads and if it fails */
  src?: string;
  /** the button's name. @default the name */
  label?: string;
  /** the menu's rows: `MenuHeader`, `MenuItem`, `MenuSeparator` */
  menu: ReactNode;
};

/** the bar's fixed words */
export type TopBarLabels = {
  /** the crumbs' <nav> name. @default "Breadcrumb" */
  breadcrumb: string;
  /** the folded back button's name. @default "Back to <label>" */
  back: (label: string) => string;
  /** the route-load line's name. @default "Loading page" */
  loading: string;
};

const LABELS: TopBarLabels = {
  breadcrumb: "Breadcrumb",
  back: (label) => `Back to ${label}`,
  loading: "Loading page",
};

type Props = {
  /** the page's place: links to the pages above it, the current page last.
   *  under 768px they fold to a back button to the page above and the
   *  current page's name. */
  crumbs?: Crumb[];
  /** a title in place of crumbs: the organization or the page, 18px. */
  title?: ReactNode;
  /** a title under 768px only, 18px like `title`: the section a phone is in,
   *  where the sidebar is a drawer. it is not content from 768px, so an
   *  `AppShell` with only this draws no bar there. */
  phone_title?: ReactNode;
  /** the brand slot, for a signed-out bar: the app's mark, linking home. */
  brand?: ReactNode;
  /** the page's actions, kept at every width: a primary button. */
  actions?: ReactNode;
  /** actions that leave under 768px: a notification bell, a secondary
   *  button. */
  secondary?: ReactNode;
  /** signed in: the 32px avatar button and its menu. `"pending"` while the
   *  session is unknown, which holds the avatar's room empty so the bar does
   *  not shift when it lands. inside an app shell, whose sidebar holds the
   *  account, leave it out. */
  account?: Account | "pending";
  /** signed out: "Log in" and the sign-up button, in the account's slot. */
  signed_out?: ReactNode;
  /** the route-load line at the bar's top edge, 0 to 100; none while
   *  `null` or left out. */
  progress?: number | null;
  labels?: Partial<TopBarLabels>;
  /** appended last, on the `<header>`. */
  classes?: string;
};

/** the app's header: where you are, the page's actions and the account.
 *  under 768px it keeps the primary action and the account, and folds the
 *  crumbs to a back button and the page's name. */
export function TopBar({
  crumbs,
  title,
  phone_title,
  brand,
  actions,
  secondary,
  account,
  signed_out,
  progress,
  labels: own,
  classes = "",
}: Props) {
  const l = { ...LABELS, ...own };
  return (
    <header className={`${bar_class} ${classes}`}>
      {progress != null && <RouteProgress value={progress} label={l.loading} />}
      <div className="flex min-inline-0 flex-1 items-center-safe gap-2">
        {brand}
        {crumbs && <Folded crumbs={crumbs} labels={l} />}
        {title !== undefined && <p className={title_class}>{title}</p>}
        {phone_title !== undefined && (
          <p className={`${title_class} md:hidden`}>{phone_title}</p>
        )}
      </div>
      <div className="flex shrink-0 items-center-safe gap-2">
        {secondary && (
          <div className="flex items-center-safe gap-2 max-md:hidden">
            {secondary}
          </div>
        )}
        {actions}
        {account === "pending" ? (
          <span aria-hidden="true" className="size-8 shrink-0" />
        ) : account ? (
          <Menu
            trigger={
              <Avatar
                as="button"
                name={account.name}
                src={account.src}
                aria-label={account.label ?? account.name}
              />
            }
          >
            {account.menu}
          </Menu>
        ) : (
          signed_out
        )}
      </div>
    </header>
  );
}

/** the crumbs from 768px; under it a ghost back button to the page above and
 *  the current page's name, 16px, cut with an ellipsis */
function Folded({ crumbs, labels }: { crumbs: Crumb[]; labels: TopBarLabels }) {
  const current = crumbs[crumbs.length - 1];
  const parent = crumbs[crumbs.length - 2];
  const back = parent && {
    "aria-label": labels.back(parent.label),
    variant: "ghost" as const,
    icon: true as const,
    children: <ArrowLeft aria-hidden="true" className="rtl:-scale-x-100" />,
  };
  return (
    <>
      <Crumbs
        items={crumbs}
        label={labels.breadcrumb}
        classes="max-md:hidden"
      />
      <div className="flex min-inline-0 items-center-safe gap-2 md:hidden">
        {back &&
          (parent.to !== undefined ? (
            <Button {...back} to={parent.to} />
          ) : parent.href !== undefined ? (
            <Button {...back} href={parent.href} />
          ) : null)}
        <p className="min-inline-0 overflow-clip text-ellipsis whitespace-nowrap font-display text-base font-bold">
          {current?.label}
        </p>
      </div>
    </>
  );
}

/** the route-load line: 2px of --primary across the top of the nearest
 *  positioned ancestor (the top bar), above everything. the app drives
 *  `value`: 5 when a navigation starts, creeping toward 95 while it runs,
 *  100 when it lands, then the line itself is removed. at 100 it fades over
 *  --duration-slow; between values it grows over the same speed, and steps
 *  under `prefers-reduced-motion`. */
export function RouteProgress({
  value,
  label = "Loading page",
}: {
  value: number;
  /** the line's name. @default "Loading page" */
  label?: string;
}) {
  const now = Math.round(Math.min(100, Math.max(0, value)));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={now}
      data-done={now === 100 || undefined}
      className="pointer-events-none absolute inset-x-0 inset-bs-0 z-top block-0.5 transition-opacity duration-slow ease-linear data-done:opacity-0"
    >
      <div
        className="block-full origin-left bg-primary transition-[scale] duration-slow ease-linear rtl:origin-right"
        style={{ scale: `${now / 100} 1` }}
      />
    </div>
  );
}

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
export function Crumbs({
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
  const titled = heading !== undefined;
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
