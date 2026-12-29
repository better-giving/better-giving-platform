import { ArrowLeft, ChevronRight, ChevronsUpDown } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { Link, type LinkProps } from "react-router";
import { Avatar } from "./avatar";
import { Breadcrumb, type Crumb } from "./breadcrumb";
import { Button } from "./button";
import { Menu } from "./menu";

export type { Crumb };

/** full literal class strings, never composed: tailwind v4 is a jit over
 *  source text. 4rem tall on the page fill, a hairline under it while the page
 *  is scrolled, 40px in, 12px under 768px, where a button in the bar takes 16px
 *  of padding. */
const bar_class = [
  "relative flex block-16 min-inline-0 items-center-safe gap-3 border-be border-hairline bg-background px-10 text-gray-12 scroll-edge-bar",
  "max-md:gap-2 max-md:px-3 max-md:[&_.btn:not(.btn-icon)]:px-4",
].join(" ");
const title_class =
  "min-inline-0 overflow-clip text-ellipsis whitespace-nowrap font-display text-lg font-bold tracking-tight";
/** the folded current page's name and `phone_title`: 16px, cut with an
 *  ellipsis */
const folded_name_class =
  "min-inline-0 overflow-clip text-ellipsis whitespace-nowrap font-display text-base font-bold";

/** the title as a control: one tab stop whose text sits on the page edge
 *  (8px in, pulled back 8px), a 36px row, gray-4 hovered, gray-5 pressed or
 *  open, the ring 2px out, cut with an ellipsis at 24rem. a 16px glyph in
 *  gray-11, 8px from the text. no pull after the brand, nor under 768px after
 *  the shell's menu button. forced colors drop the open fill: a Highlight
 *  ring 2px out marks it open. */
const ctl_class =
  "flex min-inline-0 max-inline-96 items-center-safe gap-2 rounded px-2 py-1 text-start text-gray-12 not-aria-expanded:not-active:hover:bg-gray-4 active:bg-gray-5 aria-expanded:bg-gray-5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring forced-colors:aria-expanded:outline-2 forced-colors:aria-expanded:outline-offset-2 forced-colors:aria-expanded:outline-[Highlight] [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-gray-11";
const ctl_pull = {
  first: "-ms-2",
  after_menu_button: "-ms-2 max-md:ms-0",
  none: "",
};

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

/** where the title control's back link goes: `to` renders react-router's
 *  `Link`, `href` a plain `<a>` */
export type TitleBack =
  | { to: LinkProps["to"]; href?: never }
  | {
      href: string;
      to?: never;
    };

/** the title as the organization switcher's button */
export type TitleMenu = {
  /** the action, after the title in the button's name: "switch
   *  organization" names it "<title>, switch organization" */
  label: string;
  /** the menu's rows: `MenuItem`, `MenuGroup`, `MenuSeparator` */
  menu: ReactNode;
};

/** a title that is a control takes its text, and `phone_title`, as a string:
 *  the control's name at each width is built from the text shown there. one
 *  control at a time: a page with a back link has no switcher, and no
 *  `crumbs`, whose folded back button would be a second one under 768px. */
type TitleSlot =
  | {
      title_menu?: never;
      title_back?: never;
      /** a title in place of crumbs: the organization or the page, 18px. */
      title?: ReactNode;
    }
  | {
      title_menu: TitleMenu;
      title_back?: never;
      title: string;
      phone_title?: string;
    }
  | {
      title_back: TitleBack;
      title_menu?: never;
      title: string;
      phone_title?: string;
      crumbs?: never;
    };

type Props = TitleSlot & {
  /** the page's place: links to the pages above it, the current page last.
   *  under 768px they fold to a back button to the page above and the
   *  current page's name (or `phone_title`). not with `title_back`. */
  crumbs?: Crumb[];
  /** drawn under 768px only, in the folded slot, 16px in the display face,
   *  bold, cut with an ellipsis: in place of the folded current page's name
   *  beside `crumbs`, and of `title` beside it. with `title_menu` or
   *  `title_back` it is the control's text instead, a string that names the
   *  control under 768px, and the folded name stays the current crumb's.
   *  from 768px the bar shows `crumbs` or `title` as before. */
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
  "crumbs" | "brand" | "actions" | "account" | "signed_out"
> & {
  title?: ReactNode;
};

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
  title_menu,
  title_back,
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
  const control =
    title_menu || title_back ? (
      <TitleControl
        title={title as string}
        phone_title={phone ? (phone_title as string) : undefined}
        menu={title_menu}
        back={title_back}
        pull={
          drawn(brand)
            ? "none"
            : drawn(menu_button)
              ? "after_menu_button"
              : "first"
        }
        labels={l}
      />
    ) : null;
  return (
    <header className={`${bar_class} ${hidden} ${classes}`}>
      {progress != null && <RouteProgress value={progress} label={l.loading} />}
      <div className="flex min-inline-0 flex-1 items-center-safe gap-2">
        {menu_button}
        {brand}
        {control}
        {has_crumbs(crumbs) && (
          <Folded
            crumbs={crumbs}
            phone_title={control ? undefined : phone_title}
            after_control={control !== null}
            labels={l}
          />
        )}
        {!control && drawn(title) && (
          <p className={`${title_class} ${phone ? "max-md:hidden" : ""}`}>
            {title}
          </p>
        )}
        {phone && !control && !has_crumbs(crumbs) && (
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

const capitalized = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** the title drawn as a control: `menu`, the button that opens it, named
 *  "<text>, <label>", or `back`, a link named `labels.back(<text>)`, where
 *  <text> is what shows at that width: `title`, or `phone_title` under 768px.
 *  with a phone title each text is aria-hidden and a visually hidden span
 *  after it carries that width's name, hidden with it: the name swaps by the
 *  same display toggle as the text, with no aria-label to rewrite. */
function TitleControl({
  title,
  phone_title,
  menu,
  back,
  pull,
  labels,
}: {
  title: string;
  phone_title?: string;
  menu?: TitleMenu;
  back?: TitleBack;
  pull: keyof typeof ctl_pull;
  labels: TopBarLabels;
}) {
  const className = `${ctl_class} ${ctl_pull[pull]}`;
  const name_for = (text: string) =>
    menu ? `${text}, ${menu.label}` : labels.back(text);
  const name = phone_title ? undefined : name_for(title);
  const text = phone_title ? (
    <>
      <span aria-hidden="true" className={`${title_class} max-md:hidden`}>
        {title}
      </span>
      <span className="sr-only max-md:hidden">{name_for(title)}</span>
      <span aria-hidden="true" className={`${folded_name_class} md:hidden`}>
        {phone_title}
      </span>
      <span className="sr-only md:hidden">{name_for(phone_title)}</span>
    </>
  ) : (
    <span className={title_class}>{title}</span>
  );
  if (menu)
    return (
      <Menu
        placement="bottom-start"
        label={capitalized(menu.label)}
        trigger={
          <button type="button" aria-label={name} className={className}>
            {text}
            <ChevronsUpDown aria-hidden="true" />
          </button>
        }
      >
        {menu.menu}
      </Menu>
    );
  if (!back) return null;
  const arrow = <ArrowLeft aria-hidden="true" className="rtl:-scale-x-100" />;
  return back.to !== undefined ? (
    <Link to={back.to} aria-label={name} className={className}>
      {arrow}
      {text}
    </Link>
  ) : (
    <a href={back.href} aria-label={name} className={className}>
      {arrow}
      {text}
    </a>
  );
}

/** the crumbs from 768px, after a chevron when a title control leads them;
 *  under 768px a ghost back button to the page above and the current page's
 *  name (or the phone title), 16px, cut with an ellipsis */
function Folded({
  crumbs,
  phone_title,
  after_control,
  labels,
}: {
  crumbs: Crumb[];
  phone_title?: ReactNode;
  after_control: boolean;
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
      {after_control ? (
        <div className="flex min-inline-0 items-center-safe gap-1 max-md:hidden">
          <ChevronRight
            aria-hidden="true"
            className="size-3.5 shrink-0 text-gray-11 rtl:-scale-x-100"
          />
          <Crumbs items={crumbs} label={labels.breadcrumb} />
        </div>
      ) : (
        <Crumbs
          items={crumbs}
          label={labels.breadcrumb}
          classes="max-md:hidden"
        />
      )}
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
 *  positioned ancestor (the top bar), above everything; `Highlight` under
 *  forced colors, which would paint the fill `Canvas`. the app drives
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
        className="block-full origin-left bg-primary transition-[scale] duration-slow ease-linear rtl:origin-right forced-colors:bg-[color:Highlight]"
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
