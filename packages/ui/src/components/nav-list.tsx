import { Popover, usePopover } from "@ark-ui/react/popover";
import { Portal } from "@ark-ui/react/portal";
import { Tooltip } from "@ark-ui/react/tooltip";
import { ChevronRight } from "lucide-react";
import {
  type ComponentProps,
  type ReactElement,
  type SyntheticEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Link, type LinkProps } from "react-router";
import { use_theme_host } from "../helpers/theme-host";
import { Badge } from "./badge";
import { popup_anim, popup_shell } from "./popup";

/** a link: `to` renders react-router's `Link`, `href` a plain `<a>`. */
export type NavLink = {
  label: string;
  /** a lucide glyph, or an `<img>` for a colour mark, drawn in a 16px box,
   *  centred on the label's first line. */
  icon?: ReactElement;
  /** a count badge at the row's end, on the label's first line; none at 0. */
  count?: number;
  /** `"page"` (or `true`): the page being shown, `aria-current="page"`.
   *  `"ancestor"`: the page shown is nested under this link's,
   *  `aria-current="true"`. */
  current?: boolean | "page" | "ancestor";
  /** its page is loading after a press: `aria-busy="true"`. */
  pending?: boolean;
  children?: never;
} & ({ to: LinkProps["to"]; href?: never } | { href: string; to?: never });

/** a row of links under a parent row (a section's pages: Settings and its
 *  Profile, Page, …). the parent links to the first, and is open over them
 *  while one of them is current; in a rail it shows them all in a flyout. */
export type NavParent = {
  label: string;
  icon?: ReactElement;
  children: NavLink[];
  /** names the list of children (and the rail's flyout). @default
   *  `"<label> sections"` */
  children_label?: string;
  to?: never;
  href?: never;
  count?: never;
  current?: never;
  pending?: never;
};

export type NavItem = NavLink | NavParent;

export type NavGroup = {
  /** the group's heading (an `h2`), which names it as a `role="group"`. */
  title?: string;
  items: NavItem[];
};

/** full literal class strings, never composed: tailwind v4 is a jit over
 *  source text. the ring sits 2px inside: a row fills its list's width, so an
 *  outer ring would be cut by a scrolling or clipping container. */
const ring =
  "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";
/** forced colors drop the fills and inks, so shape marks each state there,
 *  2px inside and giving way to the focus ring: the page a solid Highlight
 *  ring, the ancestor a dashed one, a pending row a dotted CanvasText one */
const current_forced =
  "forced-colors:aria-[current=page]:not-focus-visible:outline-2 forced-colors:aria-[current=page]:not-focus-visible:-outline-offset-2 forced-colors:aria-[current=page]:not-focus-visible:outline-[Highlight]";
const ancestor_forced =
  "forced-colors:aria-[current=true]:not-aria-busy:not-focus-visible:outline-2 forced-colors:aria-[current=true]:not-aria-busy:not-focus-visible:-outline-offset-2 forced-colors:aria-[current=true]:not-aria-busy:not-focus-visible:outline-dashed forced-colors:aria-[current=true]:not-aria-busy:not-focus-visible:outline-[Highlight]";
const pending_forced =
  "forced-colors:aria-busy:not-aria-[current=page]:not-focus-visible:outline-2 forced-colors:aria-busy:not-aria-[current=page]:not-focus-visible:-outline-offset-2 forced-colors:aria-busy:not-aria-[current=page]:not-focus-visible:outline-dotted forced-colors:aria-busy:not-aria-[current=page]:not-focus-visible:outline-[CanvasText]";
/** the fills: gray-4 hovered, gray-5 pressed or pending, --secondary-active
 *  on the page, which neither hover nor pending changes */
const fills =
  "hover:not-aria-[current=page]:not-aria-busy:bg-gray-4 active:not-aria-[current=page]:not-aria-busy:bg-gray-5 aria-busy:not-aria-[current=page]:bg-gray-5 aria-[current=page]:bg-secondary-active";
/** the ancestor (`aria-current="true"`): accent-11 at 600, no fill. pending
 *  is the press held: gray-11 over any ink but the page's, and the progress
 *  cursor */
const ancestor_ink =
  "aria-[current=true]:font-semibold aria-[current=true]:not-aria-busy:text-accent-11";
const pending_ink =
  "aria-busy:not-aria-[current=page]:text-gray-11 aria-busy:not-aria-[current=page]:cursor-progress";
const marks = `${fills} ${ancestor_ink} ${pending_ink} ${current_forced} ${ancestor_forced} ${pending_forced}`;
/** a row's box, shared by every row: 36px at least, 8px by 12px, the 16px
 *  glyph (an svg, or an img in the same box: contained, on the --radius
 *  corner) centred on the label's first line, 12px before it */
const row_box =
  "relative flex min-block-9 items-start gap-3 rounded px-3 py-2 text-sm font-medium transition-colors duration-fast [&>:is(svg,img)]:my-[calc(0.5lh-var(--spacing)*2)] [&>:is(svg,img)]:size-4 [&>:is(svg,img)]:shrink-0 [&>img]:rounded [&>img]:object-contain";
/** a top-level row: glyph and label gray-12 at rest, hovered and current.
 *  the parent is one too, in the rail as in the open sidebar: a link to its
 *  first child, marked as the ancestor while one of its children is the page
 *  or an ancestor of it */
const row_link = `${row_box} text-gray-12 ${marks} ${ring}`;
/** a parent's child, and a flyout row: the same box, gray-11 at rest,
 *  gray-12 hovered or current. the glyph takes the label's ink */
const sub_link = `${row_box} text-gray-11 hover:not-aria-[current=true]:not-aria-busy:text-gray-12 aria-[current=page]:text-gray-12 ${marks} ${ring}`;
/** the chevron: right while closed (left under rtl), turned down while open */
const chevron =
  "rtl:-scale-x-100 [[aria-expanded=true]>&]:rotate-90 [[aria-expanded=true]>&]:scale-x-100";
/** the rail's flyout: the floating shell 8px in, at least 12rem. its start
 *  edge carries a strip back over the gap to the row, so the pointer crosses
 *  from the row to the flyout without leaving either */
const flyout = `${popup_anim} relative min-inline-48 rounded-card border border-hairline bg-popover p-2 text-gray-12 shadow-floating z-floating before:absolute before:inset-y-0 before:-start-6.5 before:inline-6.5`;
/** the row from 768px; under it a 44px link in a sideways row, underlined in
 *  --primary and inked accent-11 when current, inked accent-11 on an accent-7
 *  underline as the ancestor, no fill pressed or pending. forced colors paint
 *  a transparent edge in a system color, which would underline every link:
 *  there the others take Canvas, the current one Highlight and the ancestor
 *  dashed Highlight. from 768px it is the row's look, rings and all. */
const section_link = `relative flex items-start gap-3 text-sm transition-colors duration-fast [&>:is(svg,img)]:my-[calc(0.5lh-var(--spacing)*2)] [&>:is(svg,img)]:size-4 [&>:is(svg,img)]:shrink-0 [&>img]:rounded [&>img]:object-contain [&>svg]:text-gray-11 ${pending_ink} max-md:-mbe-px max-md:min-block-11 max-md:items-center-safe max-md:rounded-t max-md:border-be-2 max-md:border-transparent max-md:px-4 max-md:py-2 max-md:font-semibold max-md:whitespace-nowrap max-md:text-gray-11 max-md:aria-[current=page]:border-primary max-md:aria-[current=page]:text-accent-11 max-md:aria-[current=true]:border-accent-7 max-md:aria-[current=true]:not-aria-busy:text-accent-11 max-md:forced-colors:border-[Canvas] max-md:forced-colors:aria-[current=page]:border-[Highlight] max-md:forced-colors:aria-[current=true]:border-[Highlight] max-md:forced-colors:aria-[current=true]:border-dashed md:min-block-9 md:rounded md:px-3 md:py-2 md:font-medium md:text-gray-12 md:hover:not-aria-[current=page]:not-aria-busy:bg-gray-4 md:active:not-aria-[current=page]:not-aria-busy:bg-gray-5 md:aria-busy:not-aria-[current=page]:bg-gray-5 md:aria-[current=page]:bg-secondary-active md:aria-[current=page]:[&>svg]:text-gray-12 md:aria-[current=true]:font-semibold md:aria-[current=true]:not-aria-busy:text-accent-11 md:aria-[current=true]:not-aria-busy:[&>svg]:text-accent-11 md:forced-colors:aria-[current=page]:not-focus-visible:outline-2 md:forced-colors:aria-[current=page]:not-focus-visible:-outline-offset-2 md:forced-colors:aria-[current=page]:not-focus-visible:outline-[Highlight] md:forced-colors:aria-[current=true]:not-aria-busy:not-focus-visible:outline-2 md:forced-colors:aria-[current=true]:not-aria-busy:not-focus-visible:-outline-offset-2 md:forced-colors:aria-[current=true]:not-aria-busy:not-focus-visible:outline-dashed md:forced-colors:aria-[current=true]:not-aria-busy:not-focus-visible:outline-[Highlight] md:forced-colors:aria-busy:not-aria-[current=page]:not-focus-visible:outline-2 md:forced-colors:aria-busy:not-aria-[current=page]:not-focus-visible:-outline-offset-2 md:forced-colors:aria-busy:not-aria-[current=page]:not-focus-visible:outline-dotted md:forced-colors:aria-busy:not-aria-[current=page]:not-focus-visible:outline-[CanvasText] ${ring}`;
/** under 768px the nav scrolls and the list inside it, as wide as its links,
 *  draws the hairline: a link's underline overlaps that hairline by 1px,
 *  which a list that scrolled itself would clip, and scroll 1px down for.
 *  the fade is at the end, which is the left under rtl */
const section_nav =
  "max-md:overflow-x-auto max-md:[scrollbar-width:none] max-md:[mask-image:linear-gradient(to_right,black_calc(100%-var(--spacing)*7),transparent)] max-md:rtl:[mask-image:linear-gradient(to_left,black_calc(100%-var(--spacing)*7),transparent)]";
const section_list =
  "flex gap-0.5 max-md:inline-max max-md:min-inline-full max-md:gap-1 max-md:border-be max-md:border-hairline md:flex-col";

type Props = {
  /** names the `<nav>`: "Sidebar", "Settings sections". */
  "aria-label": string;
  /** appended last, on the `<nav>`. */
  classes?: string;
} & (
  | {
      /** `rows`: the sidebar's vertical rows, in groups. */
      variant?: "rows";
      groups: NavGroup[];
      /** a tooltip at each row's inline end naming it, and its count, on
       *  hover and focus: for an icon-only rail, whose labels are out of
       *  sight. */
      tips?: boolean;
    }
  | {
      /** `section`: a page's section nav, the same rows from 768px and a
       *  sideways-scrolling underlined row under it. */
      variant: "section";
      items: NavLink[];
    }
);

/** a list of navigation links, not tabs: each row is a link, and the current
 *  one carries `aria-current="page"`. */
export function NavList(props: Props) {
  const { "aria-label": label, classes = "" } = props;
  if (props.variant === "section")
    return <SectionNav label={label} items={props.items} classes={classes} />;
  return (
    <nav aria-label={label} className={`grid content-start gap-5 ${classes}`}>
      {props.groups.map((g, i) => (
        <Group key={i} group={g} tips={props.tips ?? false} />
      ))}
    </nav>
  );
}

/** the section nav. where the row scrolls sideways (under 768px) the current
 *  link (the ancestor where no link is the page) is centred in it as far as
 *  the row allows, as it mounts and whenever that link changes: the row
 *  moves alone, never the page; at once on mount and under reduced motion,
 *  smoothly otherwise */
function SectionNav({
  label,
  items,
  classes,
}: {
  label: string;
  items: NavLink[];
  classes: string;
}) {
  const nav = useRef<HTMLElement>(null);
  const page = items.findIndex(
    (item) => item.current && item.current !== "ancestor"
  );
  const current =
    page >= 0 ? page : items.findIndex((item) => item.current === "ancestor");
  const shown = useRef<number | null>(null);
  useLayoutEffect(() => {
    const row = nav.current;
    const link = row?.querySelectorAll("li > a")[current];
    const moved = shown.current !== null && shown.current !== current;
    shown.current = current;
    if (!row || !link || row.scrollWidth <= row.clientWidth) return;
    const r = row.getBoundingClientRect();
    const a = link.getBoundingClientRect();
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    row.scrollBy({
      left: a.left + a.width / 2 - (r.left + r.width / 2),
      behavior: moved && !still ? "smooth" : "instant",
    });
  }, [current]);
  return (
    <nav ref={nav} aria-label={label} className={`${section_nav} ${classes}`}>
      <ul className={section_list}>
        {items.map((item, i) => (
          // by position: two links may share a target
          <li key={i} className="max-md:shrink-0">
            <Row item={item} link_class={section_link} />
          </li>
        ))}
      </ul>
    </nav>
  );
}

function Group({ group, tips }: { group: NavGroup; tips: boolean }) {
  const title_id = useId();
  const list = (
    <ul className="grid gap-0.5">
      {group.items.map((item, i) => (
        <li key={i}>
          {item.children ? (
            tips ? (
              <RailParent item={item} />
            ) : (
              <Parent item={item} />
            )
          ) : tips ? (
            <Tip item={item}>
              <Row item={item} link_class={row_link} />
            </Tip>
          ) : (
            <Row item={item} link_class={row_link} />
          )}
        </li>
      ))}
    </ul>
  );
  if (!group.title) return list;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset groups form controls, not links
    <div role="group" aria-labelledby={title_id} className="grid gap-0.5">
      <h2
        id={title_id}
        className="px-3 pbe-1 text-xs font-bold uppercase tracking-label text-gray-11"
      >
        {group.title}
      </h2>
      {list}
    </div>
  );
}

/** the pointer can hover and is fine: a tap neither opens nor closes the
 *  flyout, as the stylesheets' hover rules are gated the same way */
const fine_pointer = () =>
  matchMedia("(hover: hover) and (pointer: fine)").matches;

const children_name = (item: NavParent) =>
  item.children_label ?? `${item.label} sections`;

/** the parent in the open sidebar and the drawer: a link to its first child
 *  over its children, a named list (not a landmark) of the same rows, no
 *  indent, no edge: the glyphs and the labels share the top-level rows'
 *  edges. the route opens it: while one of its children is the page, or an
 *  ancestor of it, the list is in the page and the link says so, open and
 *  marked as the ancestor; it toggles nothing itself */
function Parent({ item }: { item: NavParent }) {
  const open = holds_current(item);
  const list_id = useId();
  return (
    <>
      <Row
        item={as_link(item, open)}
        // open only while marked as the ancestor, whose 600 it takes
        link_class={row_link}
        aria-current={open ? "true" : undefined}
        aria-expanded={open}
        // closed, the list is not in the page
        aria-controls={open ? list_id : undefined}
        trail={
          <ChevronRight
            data-part="chevron"
            aria-hidden="true"
            className={chevron}
          />
        }
      />
      {open && (
        <ul
          id={list_id}
          aria-label={children_name(item)}
          className="grid gap-0.5 mbs-1"
        >
          {item.children.map((child, i) => (
            <li key={i}>
              <Row item={child} link_class={sub_link} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** the parent as a link: its own label and glyph, its first child's target.
 *  `children_shown` false (closed, or the rail's flyout): a child's pending
 *  press marks the parent, the row in sight */
const as_link = (item: NavParent, children_shown: boolean): NavLink => ({
  ...item.children[0],
  label: item.label,
  icon: item.icon,
  current: false,
  pending: !children_shown && item.children.some(pending_elsewhere),
  count: undefined,
});

/** pending on a link that is not the page: pending on the page changes
 *  nothing, so it marks no parent either */
const pending_elsewhere = (c: NavLink) =>
  !!c.pending && (!c.current || c.current === "ancestor");

/** one of the parent's children is the page, or an ancestor of it */
const holds_current = (item: NavParent) => item.children.some((c) => c.current);

/** the parent in an icon-only rail: a link to its first child, marked as the
 *  ancestor while one of them is the page or an ancestor of it, and a flyout
 *  of all of them (a `nav` named like the list) 8px past the rail's edge, its
 *  title on the row. it opens on a fine pointer's hover and on keyboard
 *  focus, never on a press, which only follows the link; Tab moves into it.
 *  Escape closes it, however it opened: focus inside the flyout moves back to
 *  the link, focus on the link or anywhere else stays where it is. Enter on a
 *  flyout link follows it and closes it too, focus back on the link. Ark's
 *  popover holds the tab order into the portaled flyout, Escape from inside
 *  it, and a press or focus outside */
function RailParent({ item }: { item: NavParent }) {
  const has_current = holds_current(item);
  const [rtl, set_rtl] = useState(false);
  const [open, set_open] = useState(false);
  const theme = use_theme_host(open);
  const link = useRef<HTMLElement | null>(null);
  const content = useRef<HTMLDivElement | null>(null);
  // the focus Escape hands back to the link (or leaves on it) opens nothing;
  // the link's next blur, or the pointer coming back, clears it
  const escaped = useRef(false);
  const leaving = useRef<number | undefined>(undefined);
  useEffect(() => () => clearTimeout(leaving.current), []);
  const show = () => {
    clearTimeout(leaving.current);
    if (open) return;
    theme.place();
    set_open(true);
  };
  // the pointer leaving the link for the flyout (or back) enters the other
  // in the same dispatch, so the close waits one task. keyboard focus on the
  // link or in the flyout keeps it open; the focus a click leaves on the link
  // or on a flyout link does not, or the flyout would stay over the page it
  // opened
  const hide_soon = () => {
    clearTimeout(leaving.current);
    leaving.current = window.setTimeout(() => {
      const active = document.activeElement;
      const keyed =
        !!active?.matches(":focus-visible") &&
        (active === link.current || !!content.current?.contains(active));
      if (keyed) return;
      set_open(false);
    });
  };
  // zag's placement is physical and its `dir` defaults to ltr: both follow
  // the page's direction, read off the row as the pointer or focus reaches
  // it. ark's types leave `dir` to its LocaleProvider
  const zag_dir = { dir: rtl ? "rtl" : "ltr" };
  const popover = usePopover({
    ...zag_dir,
    open,
    onOpenChange: (e) => {
      if (e.open) theme.place();
      set_open(e.open);
    },
    autoFocus: false,
    // zag would hand focus back to the link on every close, a hover's too:
    // only Escape does, below
    restoreFocus: false,
    onEscapeKeyDown: () => {
      // only a focus Escape lands on the link is held back: with focus
      // elsewhere (the pointer opened it) nothing would clear the hold, and
      // the next Tab onto the link would open nothing
      const active = document.activeElement;
      const inside = !!content.current?.contains(active);
      escaped.current = inside || active === link.current;
      if (inside) link.current?.focus({ preventScroll: true });
    },
    positioning: {
      placement: rtl ? "left-start" : "right-start",
      gutter: 8,
      // the flyout's top 8px above the row's, as the frame draws it: its
      // title 1px under the row's top
      offset: { crossAxis: -8 },
      getAnchorRect: rail_rect,
      // a theme scope may clip with overflow, where body never did
      strategy: "fixed",
    },
  });
  // zag's trigger is a button opening a dialog: the link keeps its own role
  // and is a disclosure of a nav, which no aria-haspopup value names. the
  // flyout is not in the page while closed, so aria-controls waits for it.
  // its handlers read nothing a link lacks
  const { type: _type, ...button } = popover.getTriggerProps();
  // zag's click toggles the flyout, and its pointerdown focuses the trigger
  // on iOS and Safari, which would open it on a tap: a press on the link
  // only follows it, so both stay off the link
  const { onClick: _toggle, onPointerDown: _focus, ...rest } = button;
  const trigger = {
    ...rest,
    "aria-haspopup": undefined,
    "aria-controls": open ? button["aria-controls"] : undefined,
  } as unknown as ComponentProps<"a">;
  const reach = (el: HTMLElement) => set_rtl(is_rtl(el));
  // Enter on a flyout link follows it and closes the flyout as Escape does,
  // focus back on the link where the page stays: a click from the keyboard
  // has no pointer detail, and a pointer's click closes it as it leaves
  const close_after_key = (e: { detail: number }) => {
    if (e.detail !== 0) return;
    escaped.current = true;
    set_open(false);
    link.current?.focus({ preventScroll: true });
  };
  return (
    <Popover.RootProvider value={popover} lazyMount unmountOnExit>
      <Row
        {...trigger}
        ref={(el: HTMLAnchorElement | null) => {
          link.current = el;
          theme.anchor.current = el;
        }}
        item={as_link(item, false)}
        link_class={row_link}
        aria-current={has_current ? "true" : undefined}
        onPointerEnter={(e) => {
          if (!fine_pointer()) return;
          reach(e.currentTarget);
          escaped.current = false;
          show();
        }}
        onPointerLeave={() => fine_pointer() && hide_soon()}
        onFocus={(e) => {
          reach(e.currentTarget);
          // keyboard focus opens it; the focus a tap or a click gives the link
          // does not, as the press only follows the link
          if (!escaped.current && e.currentTarget.matches(":focus-visible"))
            show();
        }}
        onBlur={(e) => {
          trigger.onBlur?.(e);
          escaped.current = false;
        }}
        // zag hears Escape from a frame after the flyout opens: the link,
        // which holds focus from its first frame, closes it itself
        onKeyDown={(e) => {
          if (e.key !== "Escape" || !open) return;
          escaped.current = true;
          set_open(false);
        }}
      />
      {/* in the row's theme scope, so a themed rail's flyout keeps its look */}
      <Portal container={theme.host}>
        <Popover.Positioner>
          {/* zag writes role="dialog" on the content: the flyout is a nav */}
          <Popover.Content
            asChild
            role="navigation"
            ref={content}
            onPointerEnter={() => fine_pointer() && show()}
            onPointerLeave={() => fine_pointer() && hide_soon()}
          >
            <nav aria-label={children_name(item)} className={flyout}>
              <p aria-hidden="true" className="px-3 py-2 text-sm font-semibold">
                {item.label}
              </p>
              <ul className="grid gap-0.5">
                {item.children.map((child, i) => (
                  <li key={i}>
                    <Row
                      item={child}
                      link_class={sub_link}
                      onClick={close_after_key}
                    />
                  </li>
                ))}
              </ul>
            </nav>
          </Popover.Content>
        </Popover.Positioner>
      </Portal>
    </Popover.RootProvider>
  );
}

/** the row, its end moved out to the rail's: the `<aside>` the nav sits in,
 *  whose padding would otherwise put the tip over the rail. outside one, the
 *  row itself */
function rail_rect(link: unknown) {
  if (!(link instanceof HTMLElement)) return null;
  const row = link.getBoundingClientRect();
  const rail = (link.closest("aside") ?? link).getBoundingClientRect();
  return is_rtl(link)
    ? {
        x: rail.left,
        y: row.y,
        width: row.right - rail.left,
        height: row.height,
      }
    : { x: row.x, y: row.y, width: rail.right - row.x, height: row.height };
}

/** the direction the row sits in, read off its parent: zag stamps its own
 *  `dir` on the trigger */
const is_rtl = (link: Element) =>
  getComputedStyle(link.parentElement ?? link).direction === "rtl";

/** the row's name in the floating shell, 8px past the rail's edge: the label,
 *  and its count, a gap between them. the link is the trigger itself, so it
 *  keeps its own name; the tip only shows it. */
function Tip({ item, children }: { item: NavLink; children: ReactElement }) {
  const counted = (item.count ?? 0) > 0;
  // zag's placement is physical and its `dir` (written on the link and the
  // tip) defaults to ltr: both follow the page's direction, read as the row
  // mounts and again as the pointer or focus reaches it. ark's types leave
  // `dir` to its LocaleProvider, but Root hands it to zag
  const [rtl, set_rtl] = useState(false);
  const [open, set_open] = useState(false);
  const theme = use_theme_host(open);
  const read_dir = useCallback(
    (link: HTMLElement | null) => {
      theme.anchor.current = link;
      if (link) set_rtl(is_rtl(link));
    },
    [theme.anchor]
  );
  const reread = (e: SyntheticEvent<HTMLElement>) => read_dir(e.currentTarget);
  const zag_dir = { dir: rtl ? "rtl" : "ltr" };
  return (
    <Tooltip.Root
      {...zag_dir}
      open={open}
      onOpenChange={(e) => {
        if (e.open) theme.place();
        set_open(e.open);
      }}
      openDelay={50}
      lazyMount
      unmountOnExit
      positioning={{
        placement: rtl ? "left" : "right",
        gutter: 8,
        getAnchorRect: rail_rect,
        // a theme scope may clip with overflow, where body never did
        strategy: "fixed",
      }}
    >
      <Tooltip.Trigger
        asChild
        ref={read_dir}
        onPointerEnter={reread}
        onFocus={reread}
      >
        {children}
      </Tooltip.Trigger>
      {/* in the row's theme scope, so a themed rail's tip keeps its look */}
      <Portal container={theme.host}>
        <Tooltip.Positioner>
          <Tooltip.Content
            className={`${popup_anim} ${popup_shell} text-sm whitespace-nowrap`}
          >
            {item.label}
            {counted && (
              <>
                {" "}
                <span className="ms-1 text-gray-11 tabular-nums">
                  {item.count}
                </span>
              </>
            )}
          </Tooltip.Content>
        </Tooltip.Positioner>
      </Portal>
    </Tooltip.Root>
  );
}

/** the icon, the label with its count on the first line, a parent's chevron,
 *  and the dot that
 *  stands in for the count where an ancestor has `data-collapsed` (the
 *  icon-only rail). each part carries `data-part` for that rail to style.
 *  a tooltip's trigger props and ref land on the link. */
function Row({
  item,
  link_class,
  trail,
  ...trigger
}: {
  item: NavLink;
  link_class: string;
  /** after the label: a parent's chevron */
  trail?: ReactElement;
} & Omit<ComponentProps<"a">, "href" | "className" | "children">) {
  const counted = (item.count ?? 0) > 0;
  const body = (
    <>
      {item.icon}
      <span data-part="label" className="lead-row min-inline-0 flex-1">
        <span>{item.label}</span>
        {counted && (
          <span data-part="count" className="lead-1lh">
            <Badge>{item.count}</Badge>
          </span>
        )}
      </span>
      {trail}
      {counted && (
        <span
          data-part="dot"
          aria-hidden="true"
          className="absolute end-1.5 inset-bs-1.5 hidden size-2 rounded-full bg-primary in-data-collapsed:block"
        />
      )}
    </>
  );
  const current =
    item.current === "ancestor"
      ? ("true" as const)
      : item.current
        ? ("page" as const)
        : trigger["aria-current"];
  const busy = item.pending ? ("true" as const) : undefined;
  return item.to !== undefined ? (
    <Link
      {...trigger}
      to={item.to}
      aria-current={current}
      aria-busy={busy}
      className={link_class}
    >
      {body}
    </Link>
  ) : (
    <a
      {...trigger}
      href={item.href}
      aria-current={current}
      aria-busy={busy}
      className={link_class}
    >
      {body}
    </a>
  );
}
