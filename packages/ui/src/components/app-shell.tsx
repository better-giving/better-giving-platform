import {
  ChevronsUpDown,
  Menu as MenuGlyph,
  PanelLeft,
  Plus,
  Search,
  X,
} from "lucide-react";
import {
  Children,
  type ComponentProps,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Avatar } from "./avatar";
import { BareIconButton } from "./bare-icon-button";
import { Button } from "./button";
import { Menu, MenuAfterClose } from "./menu";
import { Modal } from "./modal";
import { type NavGroup, NavList } from "./nav-list";
import { bar_has_content, TopBar } from "./top-bar";

const useBeforePaint =
  typeof window === "undefined" ? useEffect : useLayoutEffect;

/** full literal class strings, never composed: tailwind v4 is a jit over
 *  source text. the sizes are the item's own variables: the sidebar 16rem,
 *  3.5rem as a rail, the bar 4rem, the footer what it measures (one 44px
 *  line until then, 0 without one). the drawer is portaled out of the shell,
 *  so it declares the bar's height for its own head too. the sidebar's track
 *  is the one layout that animates: it eases between the two widths over
 *  --duration-slow */
const bar_h = "[--ds-bar-h:--spacing(16)]";
const shell_class = [
  "grid min-block-dvh grid-cols-[var(--ds-sidebar-w)_minmax(0,1fr)] grid-rows-[var(--ds-bar-h)_minmax(0,1fr)_auto] bg-background text-gray-12 transition-[grid-template-columns] duration-slow ease-in-out max-md:grid-cols-[minmax(0,1fr)]",
  "md:data-bare:grid-rows-[minmax(0,1fr)_auto]",
  `${bar_h} [--ds-sidebar-w:--spacing(64)] [--ds-sidebar-w-collapsed:--spacing(14)] data-collapsed:[--ds-sidebar-w:var(--ds-sidebar-w-collapsed)]`,
].join(" ");
/** the footer: the page's padding inline, 24px under, a line of 14px
 *  gray-11 items 20px apart that wraps 4px under itself; its links gray-12
 *  hovered or pressed, and underlined hovered */
const footer_class =
  "flex flex-wrap gap-x-5 gap-y-1 px-5 pbe-6 text-sm/5 text-gray-11 md:px-10 [&_a]:rounded [&_a]:hover:text-gray-12 [&_a]:hover:underline [&_a]:active:text-gray-12 [&_a]:focus-visible:outline-2 [&_a]:focus-visible:outline-offset-2 [&_a]:focus-visible:outline-ring";
/** the rail: labels, group titles, counts and the account's text leave sight
 *  but stay in the accessible names; rows hold their glyph on the rail's line
 *  by padding, never by centring in a width that is still moving; groups part
 *  on a hairline instead of their titles. nav-list draws the count's dot, which
 *  fades in over the second half of the width's ease, as the rail's tools
 *  do */
const rail_class = [
  "in-data-collapsed:[&_[data-part=label]]:sr-only in-data-collapsed:[&_h2]:sr-only",
  "in-data-collapsed:[&_nav_a]:px-[calc(var(--spacing)*1.375)]",
  "in-data-collapsed:[&_nav>*+*]:border-bs in-data-collapsed:[&_nav>*+*]:border-hairline in-data-collapsed:[&_nav>*+*]:pbs-5.25",
  "in-data-collapsed:[&_[data-part=dot]]:transition-[opacity,display] in-data-collapsed:[&_[data-part=dot]]:transition-discrete in-data-collapsed:[&_[data-part=dot]]:duration-fast in-data-collapsed:[&_[data-part=dot]]:ease-out in-data-collapsed:[&_[data-part=dot]]:delay-(--duration-fast) in-data-collapsed:[&_[data-part=dot]]:starting:opacity-0",
].join(" ");
/** the sidebar's head: the mark at the start, 16px in, and the toggle at the
 *  end, 17px in, so on the 56px rail (55px inside its edge) the toggle's
 *  centre is the glyphs' 28px line. the rail draws no mark, so the 12px gap
 *  goes with it. the drawer's head: 16px each side, 8px apart */
const head_class =
  "flex block-(--ds-bar-h) shrink-0 items-center-safe gap-3 ps-4 pe-4.25 in-data-collapsed:gap-0";
const drawer_head_class =
  "flex block-(--ds-bar-h) shrink-0 items-center-safe gap-2 px-4";
/** the mark's box: as wide as the mark, and narrower when the head has less
 *  room, never pushing the button off the end. an img scales down in it (on
 *  its start edge), a word ends in an ellipsis. hidden, not clip: engines
 *  before chrome 150 and safari 27 draw no ellipsis on clipped text. its
 *  6px padding, taken back by the margin, is room inside the clip for the
 *  link's focus ring (2px, 2px off) */
const mark_box =
  "min-inline-0 flex-initial truncate rounded p-1.5 -m-1.5 [&>*]:truncate [&_img]:max-inline-full [&_img]:object-contain [&_img]:object-left rtl:[&_img]:object-right";
/** in the sidebar the mark fades out over the first half of the width's
 *  ease, from the press, and back in once the width is done on expand: a
 *  wide mark would be cut by a head still growing */
const sidebar_mark = `${mark_box} transition-[opacity,visibility] duration-fast ease-out delay-(--duration-slow) in-data-collapsed:invisible in-data-collapsed:opacity-0 in-data-collapsed:delay-0`;
/** the sidebar's toggle, at the head's end, keeps the bell's inks while the
 *  sidebar is open: a layout control, not a held-open popup, so
 *  bare-icon-button's accent and Highlight ring for `aria-expanded` are
 *  outranked here alone. the doubled attribute lifts each rule one step over
 *  the button's own */
const toggle_class =
  "ms-auto max-md:hidden [&[aria-expanded=true][aria-expanded=true]]:text-gray-11 hover:[&[aria-expanded=true][aria-expanded=true]]:text-gray-12 active:[&[aria-expanded=true][aria-expanded=true]]:text-gray-12 forced-colors:[&[aria-expanded=true][aria-expanded=true]]:not-focus-visible:outline-none";
/** search and new, under the head: 8px in and over, 12px under. the rail
 *  holds their glyphs at the start, 14px in, and parts them from the links on
 *  a hairline */
const tools_class =
  "grid shrink-0 grid-cols-[minmax(0,1fr)] gap-1 px-2 pbs-2 pbe-3 in-data-collapsed:justify-items-start in-data-collapsed:border-be in-data-collapsed:border-hairline in-data-collapsed:px-3.5 in-data-collapsed:pbe-2";
/** search: a 36px field-like button on --surface with the --input edge, its
 *  glyph on the rows' glyph line (8px + 1px + 11px in) */
const search_class =
  "flex min-block-9 inline-full cursor-pointer items-center-safe gap-2 rounded border border-input bg-surface px-2.75 text-start text-sm/5 text-gray-11 transition-colors duration-fast hover:border-input-hover active:bg-gray-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring in-data-collapsed:hidden [&>svg]:size-4 [&>svg]:shrink-0";
/** new: a nav-list row as a button, held open while its menu is */
const create_class =
  "relative flex min-block-9 inline-full cursor-pointer items-start gap-3 rounded px-3 py-2 text-start text-sm font-medium text-gray-12 transition-colors duration-fast hover:bg-gray-4 active:bg-gray-5 aria-expanded:bg-gray-5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring forced-colors:aria-expanded:outline-2 forced-colors:aria-expanded:-outline-offset-2 forced-colors:aria-expanded:outline-[Highlight] in-data-collapsed:hidden [&>svg]:my-[calc(0.5lh-var(--spacing)*2)] [&>svg]:size-4 [&>svg]:shrink-0";
/** a tool's glyph in the rail, on a 36px row like the links': shown in the
 *  rail only, fading in over the second half of the width's ease. the fade
 *  is the rail's alone, and opacity's alone: a delayed display would hold
 *  the glyphs out of their rows after search and new leave, lifting the
 *  links for the delay */
const rail_tool_class =
  "hidden in-data-collapsed:grid in-data-collapsed:my-2.5 in-data-collapsed:ms-[calc(var(--spacing)*1.375)] in-data-collapsed:transition-opacity in-data-collapsed:duration-fast in-data-collapsed:ease-out in-data-collapsed:delay-(--duration-fast) in-data-collapsed:starting:opacity-0";
/** the links: 8px over and in, 16px under; the rail's 14px in, 11px under
 *  the tools' hairline. the rail's labels are nowrap, inherited from the nav,
 *  which holds it for --duration-slow after an expand: a row that has just
 *  come back is remounted, so the hold is on the nav, and a label never wraps
 *  in a width still growing */
const nav_class =
  "scrollbars min-block-0 flex-1 overflow-x-hidden overflow-y-auto px-2 pbs-2 pbe-4 [transition:white-space_0s_var(--duration-slow)_allow-discrete] in-data-collapsed:px-3.5 in-data-collapsed:whitespace-nowrap";
const nav_after_tools_class =
  "scrollbars min-block-0 flex-1 overflow-x-hidden overflow-y-auto px-2 pbs-2 pbe-4 [transition:white-space_0s_var(--duration-slow)_allow-discrete] in-data-collapsed:px-3.5 in-data-collapsed:whitespace-nowrap in-data-collapsed:pbs-2.75";
/** site-nav's skip link chip */
const skip_class =
  "sr-only focus:not-sr-only focus:absolute focus:inset-bs-3 focus:start-3 focus:z-floating focus:rounded focus:bg-popover focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-gray-12 focus:shadow-floating focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
/** the drawer: 18rem or 85%, the full height at the inline start, the
 *  sidebar's fill with a hairline end edge and the floating shadow, sliding
 *  in from its own edge. it overrides the dialog's popup motion. */
const drawer_class = `${bar_h} fixed inset-y-0 start-0 flex block-dvh inline-[min(--spacing(72),85%)] flex-col border-e border-hairline bg-card text-gray-12 shadow-floating outline-none [--sheet-from:-100%] rtl:[--sheet-from:100%] data-[state=open]:animate-sheet-in! data-[state=closed]:animate-sheet-out!`;

/** who is signed in, at the sidebar's foot */
export type ShellAccount = {
  name: string;
  /** a line under the name: the organization. */
  org?: string;
  /** a photo; the initials show while it loads and if it fails. */
  src?: string;
  /** the account menu's rows: `MenuHeader`, `MenuItem`, `MenuSeparator`. */
  menu: ReactNode;
};

/** the sidebar's search: a button opening the app's own search */
export type ShellSearch = {
  /** the button's text and name: "Search supporters, gifts…". */
  label: string;
  onPress: () => void;
};

/** the sidebar's new: a menu of things to create, or one action */
export type ShellCreate = {
  /** the row's text and name: "New…". */
  label: string;
} & (
  | {
      /** the menu's rows: `MenuItem`, `MenuSeparator`. */
      menu: ReactNode;
      onPress?: never;
    }
  | { onPress: () => void; menu?: never }
);

/** the create the shell draws: one with neither rows nor an action (a menu
 *  gated off, or still loading) draws as none, never as a button that does
 *  nothing */
function drawn_create(create?: ShellCreate) {
  return create && (create.onPress || has_rows(create.menu))
    ? create
    : undefined;
}

/** a menu counts by what it renders: `[]` (rows mapped from a list still
 *  loading) is truthy and draws nothing */
function has_rows(menu: ReactNode) {
  return Children.toArray(menu).length > 0;
}

type Labels = {
  /** @default "Skip to content" */
  skip: string;
  /** the menu button under 768px, and the drawer's name. @default "Menu" */
  menu: string;
  /** the drawer's close button. @default "Close menu" */
  close: string;
  /** @default "Collapse sidebar" */
  collapse: string;
  /** @default "Expand sidebar" */
  expand: string;
};

const LABELS: Labels = {
  skip: "Skip to content",
  menu: "Menu",
  close: "Close menu",
  collapse: "Collapse sidebar",
  expand: "Expand sidebar",
};

/** `Omit` over each member of a union: the bar's props are one, and a plain
 *  `Omit` flattens it */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never;

type Props = {
  /** the product mark, linking home: the app's own; the registry ships no
   *  logo. the open sidebar's head and the drawer's show it; the rail shows
   *  none. */
  brand: ReactNode;
  /** @deprecated ignored: the rail's head holds the expand toggle alone.
   *  accepted for one major so an update compiles; delete it. */
  brand_collapsed?: ReactNode;
  /** a search button under the head, opening the app's own search. */
  search?: ShellSearch;
  /** a New row under the head (under search): its menu, or one action. */
  create?: ShellCreate;
  /** the sidebar's links, in groups (the `nav-list` item's rows). */
  groups: NavGroup[];
  /** the signed-in account, a button at the sidebar's foot opening its menu
   *  upward. */
  account: ShellAccount;
  /** the top bar (the `top-bar` item's props, less what the shell holds:
   *  the account, the brand slot and the menu button). a bar with no crumbs,
   *  title, actions or secondary actions draws nothing from 768px: `<main>`
   *  then starts at the frame's top edge. `progress` alone does not keep the
   *  bar: in the shell the page passes none and places `RouteProgress` as a
   *  direct child of `children`, which the shell pins. */
  bar: DistributiveOmit<
    ComponentProps<typeof TopBar>,
    "brand" | "account" | "signed_out" | "menu_button"
  >;
  /** the icon-only rail, from 768px. the app keeps it (in its own storage)
   *  and passes it back. */
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  /** the page: rendered in `<main>`. */
  children: ReactNode;
  /** the app's footer line (a copyright, its links), in `<footer>` after
   *  `<main>`: at the foot of the view on a short page, after the content on
   *  a long one. */
  footer?: ReactNode;
  /** the id of `<main>`, which the skip link moves focus to. @default "main" */
  main_id?: string;
  labels?: Partial<Labels>;
  /** appended last, on the shell's root. */
  classes?: string;
};

/** the app's frame: a sidebar (the mark and the collapse toggle, search and
 *  new, the links, the account), the top bar over the page, and `<main>`.
 *  from 768px the sidebar collapses to an icon-only rail; under it the
 *  sidebar is a drawer behind the bar's menu button. */
export function AppShell({
  brand,
  search,
  create,
  groups,
  account,
  bar,
  collapsed,
  onCollapsedChange,
  children,
  footer,
  main_id = "main",
  labels,
  classes = "",
}: Props) {
  const l = { ...LABELS, ...labels };
  const new_tool = drawn_create(create);
  const sidebar_id = useId();
  const drawer_id = useId();
  // a link press is a navigation: the drawer closes behind it, whichever link
  // it was (the mark, a row, an account menu row). the account menu's panel
  // is portaled into the dialog's content, beside this body, so the press is
  // heard there; zag clicks a link row on Enter too
  const close_on_link = useCallback((body: HTMLDivElement | null) => {
    const content = body?.closest<HTMLElement>("[role=dialog]");
    if (!content) return;
    const close = (e: Event) => {
      if ((e.target as Element).closest("a[href]")) set_drawer(false);
    };
    content.addEventListener("click", close, true);
    return () => content.removeEventListener("click", close, true);
  }, []);
  const [drawer, set_drawer] = useState(false);
  const close_ref = useRef<HTMLButtonElement>(null);
  // search from the drawer, a New with one action, and a New row that is no
  // link, wait for it to close, focus back on the menu button, so the app's
  // search, a dialog of its own, keeps the focus it takes
  const after_close = useRef<(() => void) | null>(null);
  const run_after_close = useCallback((run: () => void) => {
    after_close.current = run;
    set_drawer(false);
  }, []);
  const create_press = new_tool?.onPress;
  const drawer_create: ShellCreate | undefined =
    new_tool && create_press
      ? {
          label: new_tool.label,
          onPress: () => run_after_close(() => create_press()),
        }
      : new_tool;

  // the drawer exists only under 768px: a window widened past it closes it,
  // or its scrim would hold a page whose sidebar is back in the grid
  useEffect(() => {
    if (!drawer) return;
    const wide = matchMedia("(width >= 48rem)");
    const close = () => wide.matches && set_drawer(false);
    close();
    wide.addEventListener("change", close);
    return () => wide.removeEventListener("change", close);
  }, [drawer]);

  // --ds-view-h leaves out the footer: its height is measured, as it wraps
  // on a narrow page, before the first paint, and set on the root that
  // declares the shell's other heights
  const shell_ref = useRef<HTMLDivElement>(null);
  const footer_ref = useRef<HTMLElement>(null);
  // a falsy slot is an absent one: `footer={signed_in && <Legal />}`
  const has_footer =
    footer !== undefined && footer !== null && footer !== false;
  useBeforePaint(() => {
    const shell = shell_ref.current;
    const foot = footer_ref.current;
    if (!shell || !foot) return;
    const measure = () =>
      shell.style.setProperty("--ds-footer-h", `${foot.offsetHeight}px`);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(foot);
    return () => {
      watch.disconnect();
      shell.style.removeProperty("--ds-footer-h");
    };
  }, [has_footer]);

  const bare = !bar_has_content(bar);
  return (
    <div
      ref={shell_ref}
      data-collapsed={collapsed || undefined}
      data-bare={bare || undefined}
      className={`${shell_class} ${has_footer ? "[--ds-footer-h:--spacing(11)]" : "[--ds-footer-h:0px]"} ${classes}`}
    >
      <a href={`#${main_id}`} className={skip_class}>
        {l.skip}
      </a>
      <aside
        id={sidebar_id}
        className={`sticky inset-bs-0 z-sticky row-span-full flex block-dvh min-inline-0 flex-col border-e border-hairline bg-card max-md:hidden ${rail_class}`}
      >
        <SidebarBody
          brand={brand}
          search={search}
          create={new_tool}
          groups={groups}
          account={account}
          rail
          tips={collapsed}
          head_button={
            <BareIconButton
              aria-label={collapsed ? l.expand : l.collapse}
              aria-expanded={!collapsed}
              aria-controls={sidebar_id}
              icon={<PanelLeft />}
              tip_side="inline-end"
              onClick={() => onCollapsedChange(!collapsed)}
              classes={toggle_class}
            />
          }
        />
      </aside>
      <TopBar
        {...bar}
        classes={`sticky inset-bs-0 z-sticky ${bar.classes ?? ""}`}
        // the bar's start: the drawer's menu button under 768px
        menu_button={
          <Button
            variant="ghost"
            icon
            aria-label={l.menu}
            aria-expanded={drawer}
            // closed, the drawer is not in the page
            aria-controls={drawer ? drawer_id : undefined}
            onClick={() => {
              // reopened before a close finished: that action is dropped, or
              // a later close would run it
              after_close.current = null;
              set_drawer(true);
            }}
            classes="md:hidden"
          >
            <MenuGlyph aria-hidden="true" />
          </Button>
        }
      />
      {/* a page's RouteProgress, a direct child, pins across the top of the
          page column (over the bar, as the bar's own line sits), whatever the
          page's scroll: the shell's root is the viewport's width */}
      <main
        id={main_id}
        tabIndex={-1}
        className="flex min-inline-0 flex-col gap-5 px-5 py-6 outline-none [--ds-page-min:0px] [--ds-view-h:calc(100dvh_-_var(--ds-bar-h)_-_var(--ds-footer-h))] md:in-data-bare:[--ds-bar-h:0px] md:in-data-bare:col-start-2 md:in-data-bare:row-start-1 md:px-10 md:py-8 [&>[data-route-progress]]:fixed md:[&>[data-route-progress]]:inset-s-(--ds-sidebar-w)"
      >
        {children}
      </main>
      {has_footer && (
        <footer ref={footer_ref} className={footer_class}>
          {footer}
        </footer>
      )}
      <Modal
        size="none"
        open={drawer}
        onClose={() => set_drawer(false)}
        onExitComplete={() => {
          const run = after_close.current;
          after_close.current = null;
          run?.();
        }}
        title={l.menu}
        initialFocusEl={() => close_ref.current}
        classes={drawer_class}
      >
        <div
          id={drawer_id}
          ref={close_on_link}
          className="flex min-block-0 flex-1 flex-col"
        >
          <SidebarBody
            brand={brand}
            search={
              search && {
                ...search,
                onPress: () => run_after_close(() => search.onPress()),
              }
            }
            create={drawer_create}
            after_close={run_after_close}
            groups={groups}
            account={account}
            rail={false}
            tips={false}
            head_button={
              <BareIconButton
                ref={close_ref}
                aria-label={l.close}
                icon={<X />}
                tip={false}
                onClick={() => set_drawer(false)}
                classes="ms-auto"
              />
            }
          />
        </div>
      </Modal>
    </div>
  );
}

/** the head (the mark, and the toggle or the drawer's close button), search
 *  and new, the links, and the account: the grid's sidebar and the drawer
 *  draw the same body. `rail` marks the grid's sidebar, the one that can
 *  collapse: it adds each tool's glyph for the rail and the mark's fade.
 *  `tips` is set while it is the rail: the links' tips and a parent's flyout */
function SidebarBody({
  brand,
  search,
  create,
  groups,
  account,
  rail,
  tips,
  head_button,
  after_close,
}: {
  brand: ReactNode;
  search?: ShellSearch;
  create?: ShellCreate;
  groups: NavGroup[];
  account: ShellAccount;
  rail: boolean;
  tips: boolean;
  /** the toggle, or the drawer's close button, at the head's end */
  head_button: ReactNode;
  /** the drawer's: runs a New row's action once the drawer has closed */
  after_close?: (run: () => void) => void;
}) {
  const tools = !!(search || create);
  return (
    <>
      <div className={rail ? head_class : drawer_head_class}>
        {brand && <div className={rail ? sidebar_mark : mark_box}>{brand}</div>}
        {head_button}
      </div>
      {tools && (
        <div className={tools_class}>
          {search && (
            <>
              <button
                type="button"
                className={search_class}
                onClick={() => search.onPress()}
              >
                <Search aria-hidden="true" />
                <span className="min-inline-0 truncate">{search.label}</span>
              </button>
              {rail && (
                <span className={rail_tool_class}>
                  <BareIconButton
                    size="sm"
                    aria-label={search.label}
                    icon={<Search />}
                    tip_side="inline-end"
                    onClick={() => search.onPress()}
                  />
                </span>
              )}
            </>
          )}
          {create && (
            <MenuAfterClose value={after_close ?? null}>
              <Create create={create} rail={rail} />
            </MenuAfterClose>
          )}
        </div>
      )}
      <NavList
        aria-label="Sidebar"
        groups={groups}
        tips={tips}
        classes={tools ? nav_after_tools_class : nav_class}
      />
      {/* the rail's 32px avatar is wider than the 8px insets leave: the rail
          drops them, so it centres on the glyphs' line */}
      <div className="shrink-0 border-bs border-hairline px-2 py-3 pbe-[calc(--spacing(3)+env(safe-area-inset-bottom,0px))] in-data-collapsed:px-0">
        <Menu
          placement="top-start"
          trigger={
            <button
              type="button"
              className="flex inline-full cursor-pointer items-center-safe gap-3 rounded px-1 py-2 text-start transition-colors duration-fast hover:bg-gray-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-expanded:bg-gray-5 forced-colors:aria-expanded:outline-2 forced-colors:aria-expanded:-outline-offset-2 forced-colors:aria-expanded:outline-[Highlight] in-data-collapsed:p-1 in-data-collapsed:ps-[calc(var(--spacing)*2.875)]"
            >
              <Avatar name={account.name} src={account.src} decorative />
              <span className="grid min-inline-0 flex-1 in-data-collapsed:sr-only">
                <span className="min-inline-0 truncate text-sm/tight font-semibold">
                  {account.name}
                </span>
                {account.org && (
                  <span className="min-inline-0 truncate text-xs/tight text-gray-11">
                    {account.org}
                  </span>
                )}
              </span>
              <ChevronsUpDown
                aria-hidden="true"
                className="size-4 shrink-0 text-gray-11 in-data-collapsed:hidden"
              />
            </button>
          }
        >
          {account.menu}
        </Menu>
      </div>
    </>
  );
}

/** new: a row opening its menu or running its action, and in the rail its
 *  glyph alone. each has its own menu, as only one is ever shown. `create`
 *  is a `drawn_create`'s: without an action it has rows */
function Create({ create, rail }: { create: ShellCreate; rail: boolean }) {
  const { onPress } = create;
  // the event stays here: onPress takes nothing
  const press = onPress && (() => onPress());
  const row = (
    <button type="button" className={create_class} onClick={press}>
      <Plus aria-hidden="true" />
      <span className="min-inline-0 flex-1">{create.label}</span>
    </button>
  );
  const glyph = (
    <BareIconButton
      size="sm"
      aria-label={create.label}
      icon={<Plus />}
      tip_side="inline-end"
      onClick={press}
    />
  );
  return (
    <>
      {press ? (
        row
      ) : (
        <Menu placement="bottom-start" trigger={row}>
          {create.menu}
        </Menu>
      )}
      {rail && (
        <span className={rail_tool_class}>
          {press ? (
            glyph
          ) : (
            <Menu placement="bottom-start" trigger={glyph}>
              {create.menu}
            </Menu>
          )}
        </span>
      )}
    </>
  );
}
