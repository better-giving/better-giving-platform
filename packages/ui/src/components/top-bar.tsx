import { ArrowLeft } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { Avatar } from "./avatar";
import { Breadcrumb, type Crumb } from "./breadcrumb";
import { Button } from "./button";
import { Menu } from "./menu";

export type { Crumb };

/** full literal class strings, never composed: tailwind v4 is a jit over
 *  source text. 4rem tall on the page fill with a hairline under it, 40px in,
 *  12px under 768px, where a button in the bar takes 16px of padding. */
const bar_class = [
  "relative flex block-16 min-inline-0 items-center-safe gap-3 border-be border-hairline bg-background px-10 text-gray-12",
  "max-md:gap-2 max-md:px-3 max-md:[&_.btn:not(.btn-icon)]:px-4",
].join(" ");
const title_class =
  "min-inline-0 overflow-clip text-ellipsis whitespace-nowrap font-display text-lg font-bold tracking-tight";
/** the folded current page's name and `phone_title`: 16px, cut with an
 *  ellipsis */
const folded_name_class =
  "min-inline-0 overflow-clip text-ellipsis whitespace-nowrap font-display text-base font-bold";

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
   *  current page's name (or `phone_title`). */
  crumbs?: Crumb[];
  /** a title in place of crumbs: the organization or the page, 18px. */
  title?: ReactNode;
  /** drawn under 768px only, in the folded slot, 16px in the display face,
   *  bold, cut with an ellipsis: in place of the folded current page's name
   *  beside `crumbs`, and of `title` beside it. from 768px the bar shows
   *  `crumbs` or `title` as before. */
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
   *  `null` or left out. it does not keep an otherwise empty bar. */
  progress?: number | null;
  /** the app shell's drawer button, drawn under 768px, where it always keeps
   *  the bar. the shell sets it; leave it out elsewhere. */
  menu_button?: ReactNode;
  labels?: Partial<TopBarLabels>;
  /** appended last, on the `<header>`. */
  classes?: string;
};

/** a slot that draws something: `null`, `undefined`, `false` and `""` do not */
const drawn = (node: unknown) =>
  node !== undefined && node !== null && node !== false && node !== "";

const has_crumbs = (crumbs: Crumb[] | undefined): crumbs is Crumb[] =>
  crumbs !== undefined && crumbs.length > 0;

type Slots = Pick<
  Props,
  "crumbs" | "title" | "brand" | "actions" | "account" | "signed_out"
>;

/** the slots that draw at every width */
const draws_at_any_width = ({
  crumbs,
  title,
  brand,
  actions,
  account,
  signed_out,
}: Slots) =>
  has_crumbs(crumbs) ||
  [title, brand, actions, account, signed_out].some(drawn);

/** whether the bar has anything to draw from 768px: crumbs, a title, the
 *  brand, actions, secondary actions, or the account (or its held room, or
 *  the signed-out buttons). `phone_title`, `menu_button` and `progress` do not
 *  count: they draw under 768px only, or on the page's route-load line. a bar
 *  without any draws no row and no hairline at that width. */
export function bar_has_content(props: Slots & Pick<Props, "secondary">) {
  return draws_at_any_width(props) || drawn(props.secondary);
}

/** the app's header: where you are, the page's actions and the account.
 *  under 768px it keeps the primary action and the account, and folds the
 *  crumbs to a back button and the page's name.
 *
 *  a bar with nothing to draw draws nothing: no row, no hairline, at each
 *  width on its own, so a bar of `secondary` alone is gone under 768px. in an
 *  app shell it still draws the drawer's menu button under 768px. */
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
  menu_button,
  labels: own,
  classes = "",
}: Props) {
  const l = { ...LABELS, ...own };
  const any_width = draws_at_any_width({
    crumbs,
    title,
    brand,
    actions,
    account,
    signed_out,
  });
  const phone = drawn(phone_title);
  const wide = any_width || drawn(secondary);
  const narrow = any_width || phone || drawn(menu_button);
  if (!wide && !narrow) return null;
  const hidden = !narrow ? "max-md:hidden" : !wide ? "md:hidden" : "";
  return (
    <header className={`${bar_class} ${hidden} ${classes}`}>
      {progress != null && <RouteProgress value={progress} label={l.loading} />}
      <div className="flex min-inline-0 flex-1 items-center-safe gap-2">
        {menu_button}
        {brand}
        {has_crumbs(crumbs) && (
          <Folded crumbs={crumbs} phone_title={phone_title} labels={l} />
        )}
        {drawn(title) && (
          <p className={`${title_class} ${phone ? "max-md:hidden" : ""}`}>
            {title}
          </p>
        )}
        {phone && !has_crumbs(crumbs) && (
          <p className={`${folded_name_class} md:hidden`}>{phone_title}</p>
        )}
      </div>
      <div className="flex shrink-0 items-center-safe gap-2">
        {drawn(secondary) && (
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
 *  the current page's name (or the phone title), 16px, cut with an ellipsis */
function Folded({
  crumbs,
  phone_title,
  labels,
}: {
  crumbs: Crumb[];
  phone_title?: ReactNode;
  labels: TopBarLabels;
}) {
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
        <p className={folded_name_class}>
          {drawn(phone_title) ? phone_title : current?.label}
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
 *  under `prefers-reduced-motion`. a bar with nothing else to draw does not
 *  draw, so in an app shell the page places this as a direct child of its
 *  content: the shell pins it across the top of the page column. */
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
      data-route-progress=""
      className="pointer-events-none absolute inset-x-0 inset-bs-0 z-top block-0.5 transition-opacity duration-slow ease-linear data-done:opacity-0"
    >
      <div
        className="block-full origin-left bg-primary transition-[scale] duration-slow ease-linear rtl:origin-right"
        style={{ scale: `${now / 100} 1` }}
      />
    </div>
  );
}

/** the trail of pages above this one: the `breadcrumb` item's trail, kept
 *  here for the callers that import it from the top bar. same props. */
export function Crumbs(props: ComponentProps<typeof Breadcrumb>) {
  return <Breadcrumb {...props} />;
}
