import { Ellipsis } from "lucide-react";
import {
  type ReactElement,
  type ReactNode,
  useRef,
  useSyncExternalStore,
} from "react";
import type { LinkProps } from "react-router";
import { Button } from "./button";
import { Menu, MenuItem } from "./menu";
import { type Crumb, Crumbs } from "./top-bar";

/** a secondary action: a secondary button from 640px, a row of the More
 *  menu under it. `to` or `href` makes it a link, `onSelect` an action. */
export type PageAction = {
  label: string;
  /** a lucide glyph, shown in the menu row */
  icon?: ReactElement;
  onSelect?: () => void;
} & (
  | { to: LinkProps["to"]; href?: never }
  | { href: string; to?: never }
  | { to?: never; href?: never }
);

/** what both shapes take */
type Shared = {
  /** renamed `parents` in 2.0.0: an old `crumbs`, even in a spread, is a
   *  type error rather than a trail that silently draws nothing. */
  crumbs?: never;
  /** the page's name: its one `h1`, and the tab title's twin. On a page with
   *  a sidebar entry it is visually hidden (the active nav row and the tab
   *  title already say where the reader is); on a nested page it is the
   *  current crumb. */
  title: ReactNode;
  /** the trail's `<nav>` name, when there are `parents`.
   *  @default "Breadcrumb" */
  crumbs_label?: string;
  /** a button beside the primary from 640px; under it one of the More menu's
   *  first rows. a page with a primary and several other actions lists them in
   *  `more` instead, at every width */
  secondary?: PageAction[];
  /** the primary action: a `Button variant="primary"`. under 640px it fills
   *  the row beside More, unless `primary_width` is `"own"`. */
  primary?: ReactNode;
  /** the primary's width under 640px: `"fill"` takes the row beside More,
   *  `"own"` keeps the button as wide as its label, at the row's end.
   *  @default "fill" */
  primary_width?: "fill" | "own";
  /** the More menu's rows (`MenuItem`, `MenuSeparator`), behind a secondary
   *  icon button named `more_label`. under 640px the menu is as wide as the
   *  row of actions, its edges on the row's */
  more?: ReactNode;
  /** @default "More actions" */
  more_label?: string;
  /** the registry `TabList`, inside the page's `Tabs`. the header draws a
   *  hairline under the tabs, and none without them. */
  tabs?: ReactNode;
  /** appended last, on the `<header>`. a page with a sidebar entry and no
   *  actions or tabs has no `<header>`, only the hidden `h1`, so nothing to
   *  append to. */
  classes?: string;
};

/** a page with a sidebar entry: no visible title, no status line, no
 *  crumbs. `description` and `badge` are type errors here. */
type SidebarPage = Shared & {
  parents?: undefined;
  badge?: never;
  description?: never;
};

/** a nested or hidden page, with no sidebar entry */
type NestedPage = Shared & {
  /** the pages above this one, nearest last, at least one: the trail ends in
   *  `title`, the current crumb and the page's `h1`. never put the current
   *  page in it. */
  parents: [Crumb, ...Crumb[]];
  /** a status after the current crumb, on its first line when it wraps: a
   *  `Badge` */
  badge?: ReactNode;
  /** the status line under the trail, 14px gray-11 */
  description?: ReactNode;
};

type Props = SidebarPage | NestedPage;

const NARROW = "(width < 40rem)";
const subscribe = (on_change: () => void) => {
  const query = window.matchMedia(NARROW);
  query.addEventListener("change", on_change);
  return () => query.removeEventListener("change", on_change);
};
/** under 640px, where the secondary actions move into the More menu; wide on
 *  the server */
const use_narrow = () =>
  useSyncExternalStore(
    subscribe,
    () => window.matchMedia(NARROW).matches,
    () => false
  );

/** the top of a page. A page with a sidebar entry shows no title: its `h1`
 *  stays in the page, visually hidden, and the header is one end-aligned row
 *  of actions with the tabs under it (16px: the header's 12px gap and the
 *  tab scroller's 4px), or nothing at all (just the `h1`) when it has
 *  neither. A nested page leads with the trail of its `parents` into
 *  `title`, the current crumb at 14px, with the status after it and the
 *  status line under it, and the actions at the end of the row, centered on
 *  that trail block (the trail and the status line). The trail wraps and
 *  nothing folds. under 640px the secondary actions move into the
 *  More menu, the primary fills the row beside it, the menu opens on the row's
 *  two edges, and the tabs scroll sideways under a 28px fade. */
export function PageHeader({
  parents,
  crumbs_label,
  title,
  badge,
  description,
  secondary = [],
  primary,
  primary_width = "fill",
  more,
  more_label = "More actions",
  tabs,
  classes = "",
}: Props) {
  const narrow = use_narrow();
  const row = useRef<HTMLDivElement>(null);
  const moved = narrow ? secondary : [];
  const has_more = !!more || moved.length > 0;
  const has_actions = secondary.length > 0 || !!primary || has_more;
  const trail = parents && parents.length > 0 ? parents : undefined;
  if (!trail && !has_actions && !tabs)
    return <h1 className="sr-only">{title}</h1>;
  const actions = has_actions && (
    <div
      ref={row}
      className="flex shrink-0 items-center-safe gap-2 max-sm:inline-full"
    >
      {secondary.map((a) => (
        <SecondaryButton key={a.label} action={a} />
      ))}
      {primary && (
        // the width skips a tip, which is drawn beside its button
        <div
          className={
            primary_width === "own"
              ? "flex max-sm:ms-auto"
              : "flex max-sm:flex-1 max-sm:*:not-[[role=tooltip]]:inline-full"
          }
        >
          {primary}
        </div>
      )}
      {has_more && (
        <Menu
          anchor={narrow ? row : undefined}
          trigger={
            <Button variant="secondary" icon aria-label={more_label}>
              <Ellipsis aria-hidden="true" />
            </Button>
          }
        >
          {moved.map((a) => (
            <MovedItem key={a.label} action={a} />
          ))}
          {more}
        </Menu>
      )}
    </div>
  );
  return (
    <header className={`grid min-inline-0 gap-3 ${classes}`}>
      {trail ? (
        <div className="flex flex-wrap items-center-safe justify-between gap-x-6 gap-y-3">
          <div className="grid min-inline-0 shrink grow basis-80 gap-1">
            <Crumbs
              items={trail}
              label={crumbs_label}
              heading={
                <div className="lead-row [&>:first-child]:flex-initial">
                  <h1
                    aria-current="page"
                    className="min-inline-0 wrap-anywhere"
                  >
                    {title}
                  </h1>
                  {badge && <span className="lead-1lh">{badge}</span>}
                </div>
              }
            />
            {description && (
              <p className="text-sm text-gray-11">{description}</p>
            )}
          </div>
          {actions}
        </div>
      ) : (
        <>
          <h1 className="sr-only">{title}</h1>
          {actions && (
            <div className="flex flex-wrap items-center-safe justify-end gap-x-6 gap-y-3">
              {actions}
            </div>
          )}
        </>
      )}
      {tabs && (
        // the scroller clips; its padding holds the tabs' ring, 2px out, and
        // the margins take the padding back, all but the 4px above the row:
        // with the header's gap, the 16px the frame puts above the tabs
        <div className="-mx-1 -mbe-1 overflow-x-auto p-1 [scrollbar-width:none] max-sm:[mask-image:linear-gradient(to_right,black_calc(100%-var(--spacing)*7),transparent)] max-sm:rtl:[mask-image:linear-gradient(to_left,black_calc(100%-var(--spacing)*7),transparent)]">
          {tabs}
        </div>
      )}
    </header>
  );
}

function SecondaryButton({ action: a }: { action: PageAction }) {
  const shared = { variant: "secondary" as const, classes: "max-sm:hidden" };
  if (a.to !== undefined)
    return (
      <Button {...shared} to={a.to}>
        {a.label}
      </Button>
    );
  if (a.href !== undefined)
    return (
      <Button {...shared} href={a.href}>
        {a.label}
      </Button>
    );
  return (
    <Button {...shared} onClick={a.onSelect}>
      {a.label}
    </Button>
  );
}

function MovedItem({ action: a }: { action: PageAction }) {
  const shared = {
    value: `page-action-${a.label}`,
    icon: a.icon,
    onSelect: a.onSelect,
    children: a.label,
  };
  if (a.to !== undefined) return <MenuItem {...shared} to={a.to} />;
  if (a.href !== undefined) return <MenuItem {...shared} href={a.href} />;
  return <MenuItem {...shared} />;
}
