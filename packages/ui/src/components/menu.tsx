import { Menu as ArkMenu } from "@ark-ui/react/menu";
import { Portal } from "@ark-ui/react/portal";
import {
  createContext,
  type ReactElement,
  type ReactNode,
  type Ref,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Link, type LinkProps } from "react-router";
import { held_anchor, read_anchor } from "../helpers/held-anchor";
import { use_theme_host } from "../helpers/theme-host";
import { popup_anim } from "./popup";

/** full literal class strings, never composed: tailwind v4 is a jit over
 *  source text. the panel is the floating shell (popover fill, hairline edge,
 *  floating shadow, card corner) at 8px in, at most 24rem tall and never
 *  taller than the viewport less 16px: past that a `MenuScroller` in it
 *  scrolls, or the panel itself does. a grid's rows never shrink under its max
 *  height, so with a scroller the panel is a flex column, the same stack, whose
 *  scroller does. */
const content_class = `${popup_anim} grid has-[>[data-menu-scroller]]:flex has-[>[data-menu-scroller]]:flex-col max-block-[min(--spacing(96),calc(100dvh-(--spacing(4))))] overflow-y-auto overscroll-contain gap-0.5 rounded-card border border-hairline bg-popover p-2 text-gray-12 shadow-floating outline-none z-floating`;
/** 12rem to 20rem wide, and never wider than the viewport less 16px */
const own_width =
  "inline-max min-inline-48 max-inline-[min(--spacing(80),calc(100vw-(--spacing(4))))]";
/** the anchor's width, which zag measures at each placement */
const anchor_width = "inline-(--reference-width)";

/** zag highlights a row under the pointer and under the arrow keys alike
 *  (`data-highlighted`), while focus stays on the panel. the ring is the
 *  keyboard's, 2px inside the row: the panel carries `data-pointer` from the
 *  pointer's last move until the next key. a disabled row is skipped by the
 *  arrows and never highlighted. */
const row_states = [
  "[&_svg]:size-4 [&_svg]:shrink-0",
  "in-[[role=menu]:not([data-pointer])]:data-highlighted:outline-2 in-[[role=menu]:not([data-pointer])]:data-highlighted:-outline-offset-2 in-[[role=menu]:not([data-pointer])]:data-highlighted:outline-ring",
  // forced colors drop the highlight's fill: the select item's CanvasText ring
  "forced-colors:data-highlighted:outline-2 forced-colors:data-highlighted:-outline-offset-2 forced-colors:data-highlighted:outline-[CanvasText]",
  "data-disabled:cursor-not-allowed data-disabled:opacity-60",
];
const item_class = [
  "flex min-block-9 inline-full cursor-pointer items-start gap-2 rounded p-2 text-start text-sm font-medium pointer-coarse:min-block-11",
  ...row_states,
].join(" ");
/** the row's metrics with 12px from the box to the label */
const check_class = [
  "flex min-block-9 inline-full cursor-pointer items-start gap-3 rounded p-2 text-start text-sm font-medium pointer-coarse:min-block-11",
  ...row_states,
].join(" ");
const tone_class = {
  neutral:
    "text-gray-12 [&_svg]:text-gray-11 data-highlighted:bg-gray-4 data-highlighted:active:bg-gray-5",
  destructive:
    "text-destructive-subtle-fg [&_svg]:text-destructive-subtle-fg data-highlighted:bg-destructive-subtle",
};

/** zag puts focus back on the trigger after Escape, but after a selection
 *  under a controlled `open` it can leave it on the closing panel, and then on
 *  <body> once the panel unmounts. focus that landed somewhere real (a click
 *  on another field) is left there. */
const return_focus = (trigger: HTMLElement | null, panel: HTMLElement | null) =>
  requestAnimationFrame(() => {
    if (!trigger?.isConnected) return;
    const doc = trigger.ownerDocument;
    const active = doc.activeElement;
    if (!active || active === doc.body || panel?.contains(active))
      trigger.focus({ preventScroll: true });
  });

/** the header's id, which describes the panel, and its presence */
type HeaderSlot = { id: string; set_shown: (shown: boolean) => void };
const HeaderContext = createContext<HeaderSlot | null>(null);

/** a surface that closes behind a chosen row (the app shell's drawer) provides
 *  this: a `MenuItem` that is no link hands it its `onSelect`, which runs once
 *  the surface has closed */
export const MenuAfterClose = createContext<((run: () => void) => void) | null>(
  null
);

type Placement = "bottom-end" | "bottom-start" | "top-start" | "top-end";

type Props = {
  /** the button that opens the menu: one element that spreads the props it
   *  gets onto its `<button>` (a `BareIconButton`, a `Button`, an
   *  `Avatar as="button"`). it gets `aria-haspopup="menu"`, `aria-expanded`
   *  and `aria-controls`; the panel is named by it. */
  trigger: ReactElement;
  /** `MenuItem`, `MenuCheckboxItem`, `MenuGroup`, `MenuScroller`,
   *  `MenuSeparator` and `MenuHeader`. */
  children: ReactNode;
  /** where the panel opens, 4px from the trigger: `bottom-end` under a row's
   *  trigger, `top-start` above a sidebar's account button.
   *  @default "bottom-end" */
  placement?: Placement;
  /** the open panel stays where it opened while the page around its trigger
   *  changes, for rows whose choice moves the trigger: a row under the pointer
   *  is then still under it after the page shifts. it follows the reader's
   *  scroll, and goes back to its trigger when the window changes size and each
   *  time it opens. @default false */
  hold_place?: boolean;
  /** the element whose two side edges the panel takes, 4px under it, in place
   *  of the trigger's end and the panel's own width: the row the trigger sits
   *  in, for a panel as wide as that row. without one, or while its ref is
   *  empty, the trigger places the panel. */
  anchor?: RefObject<HTMLElement | null>;
  /** controlled open state, with `onOpenChange`. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** `false` keeps the panel open after a row is chosen, for a list of
   *  `MenuCheckboxItem`s ticked one after another. @default true */
  close_on_select?: boolean;
  /** the panel's name, in place of the trigger's: a trigger named for its
   *  value ("Greenfield Food Bank, switch organization") names its panel for
   *  the action ("Switch organization"). */
  label?: string;
  /** appended last, on the panel. */
  classes?: string;
  /** the trigger, as a ref: to move focus to it yourself. */
  ref?: Ref<HTMLButtonElement>;
};

/** a menu of actions on Ark UI, always rendered in a portal: a card's
 *  `overflow: hidden` never clips it. the arrow keys, Home and End move the
 *  highlight and skip disabled rows, typing jumps to a label, Enter and Space
 *  select, Escape and Tab close it and focus returns to the trigger. */
export function Menu({
  trigger,
  children,
  placement = "bottom-end",
  hold_place = false,
  anchor,
  open,
  onOpenChange,
  close_on_select = true,
  label,
  classes = "",
  ref,
}: Props) {
  const [is_open, set_open] = useState(false);
  const shown = open ?? is_open;
  const theme = use_theme_host(shown);
  const header_id = useId();
  const label_id = useId();
  const [described, set_described] = useState(false);
  const [header] = useState<HeaderSlot>(() => ({
    id: header_id,
    set_shown: set_described,
  }));
  const hold = useRef(held_anchor());
  // each opening starts afresh, one the app asks for too. a cleanup runs before
  // the effects of the same commit, so before zag places the panel
  useLayoutEffect(() => {
    if (shown) return;
    return () => {
      hold.current = held_anchor();
    };
  }, [shown]);
  // zag keeps the functions it was given when the panel opened, and an open
  // panel's anchor can change (a row's at a breakpoint): they read it here
  const row = useRef(anchor);
  useLayoutEffect(() => {
    row.current = anchor;
  });
  const placed_by = () => row.current?.current ?? theme.anchor.current;
  const set = (next: boolean) => {
    set_open(next);
    onOpenChange?.(next);
  };
  const anchor_ref = useCallback(
    (el: HTMLButtonElement | null) => {
      theme.anchor.current = el;
      if (typeof ref === "function") ref(el);
      else if (ref) ref.current = el;
    },
    [ref, theme.anchor]
  );
  return (
    <ArkMenu.Root
      open={shown}
      onOpenChange={(d) => {
        // before zag moves focus into the panel
        if (d.open) theme.place();
        else return_focus(theme.anchor.current, theme.host.current);
        set(d.open);
      }}
      // fixed: a theme scope may clip with overflow, where body never did
      positioning={{
        placement,
        gutter: 4,
        strategy: "fixed",
        getAnchorElement: placed_by,
        getAnchorRect: hold_place
          ? () => {
              const el = placed_by();
              return el && hold.current(read_anchor(el));
            }
          : undefined,
        // a panel on both edges of its anchor is not moved off them to keep
        // zag's 8px from the screen's edge
        slide: !anchor,
      }}
      closeOnSelect={close_on_select}
      // Enter on a link row. zag's own default dispatches a click that does
      // not bubble, so React never sees it, the router's `Link` does not
      // intercept it and the browser loads the page. click() bubbles
      navigate={({ node }) => node.click()}
      lazyMount
      unmountOnExit
    >
      <ArkMenu.Trigger ref={anchor_ref} asChild>
        {trigger}
      </ArkMenu.Trigger>
      <Portal container={theme.host}>
        <ArkMenu.Positioner>
          <ArkMenu.Content
            className={`${content_class} ${anchor ? anchor_width : own_width} ${classes}`}
            // the header is no row, so the reader's menu mode skips it: its
            // text reaches the reader as the panel's description
            aria-describedby={described ? header_id : undefined}
            // zag names the panel by the trigger, and an undefined prop does
            // not override it
            aria-labelledby={label ? label_id : undefined}
            onPointerMove={(e) => {
              e.currentTarget.dataset.pointer = "";
            }}
            // Tab closes, focus back on the trigger. zag closes only when
            // focus lands elsewhere in the page, and from a panel portaled
            // last in <body> it lands nowhere
            onKeyDown={(e) => {
              delete e.currentTarget.dataset.pointer;
              if (e.key !== "Tab") return;
              e.preventDefault();
              set(false);
            }}
          >
            {label && (
              <span id={label_id} hidden>
                {label}
              </span>
            )}
            <HeaderContext value={header}>{children}</HeaderContext>
          </ArkMenu.Content>
        </ArkMenu.Positioner>
      </Portal>
    </ArkMenu.Root>
  );
}

type ItemProps = {
  /** unique in the menu; typeahead matches the label, not this. */
  value: string;
  /** the label. it wraps; the icon stays on its first line. */
  children: ReactNode;
  /** a lucide glyph, drawn 16px in gray-11 (the destructive ink on a
   *  destructive row). */
  icon?: ReactElement;
  /** a delete or a removal: `--destructive-subtle-fg`, highlighted on
   *  `--destructive-subtle`. */
  destructive?: boolean;
  /** skipped by the arrow keys and typeahead, opacity .6. */
  disabled?: boolean;
  /** what the row does; the menu closes after it. under a `MenuAfterClose`
   *  (the app-shell drawer), a row that is no link runs it once that surface
   *  has closed. */
  onSelect?: () => void;
  /** appended last. */
  classes?: string;
} & (
  | { to: LinkProps["to"]; href?: never }
  | { href: string; to?: never }
  | { to?: never; href?: never }
);

/** one row of the menu, a `menuitem`. `to` renders react-router's `Link` and
 *  `href` a plain `<a>`, as the row itself; otherwise it is a `<div>` that
 *  acts through `onSelect`. */
export function MenuItem({
  value,
  children,
  icon,
  destructive,
  disabled,
  onSelect,
  classes = "",
  to,
  href,
}: ItemProps) {
  const after_close = useContext(MenuAfterClose);
  const act =
    onSelect && after_close && to === undefined && href === undefined
      ? () => after_close(onSelect)
      : onSelect;
  const body = (
    <>
      {icon && <span className="lead-1lh">{icon}</span>}
      <span className="min-inline-0 flex-1">{children}</span>
    </>
  );
  const className = `${item_class} ${tone_class[destructive ? "destructive" : "neutral"]} ${classes}`;
  const shared = { value, disabled, onSelect: act, className };
  if (to !== undefined)
    return (
      <ArkMenu.Item {...shared} asChild>
        <Link to={to}>{body}</Link>
      </ArkMenu.Item>
    );
  if (href !== undefined)
    return (
      <ArkMenu.Item {...shared} asChild>
        <a href={href}>{body}</a>
      </ArkMenu.Item>
    );
  return <ArkMenu.Item {...shared}>{body}</ArkMenu.Item>;
}

type CheckboxItemProps = {
  /** unique in the menu; typeahead matches a text label, not this. */
  value: string;
  /** `"mixed"` for a row over a partly ticked set (an "All" row). */
  checked: boolean | "mixed";
  /** the next state: `true` from unticked or mixed, `false` from ticked. */
  on_checked_change: (next: boolean) => void;
  /** the label. it wraps; the box stays on its first line. */
  children: ReactNode;
  /** appended last. */
  classes?: string;
};

/** a row with a checkbox, a `menuitemcheckbox`: a 16px box before the label,
 *  on the `MenuItem`'s metrics and highlight. a ticked row is not tinted; the
 *  box carries the state. pair with `close_on_select={false}` on the menu. */
export function MenuCheckboxItem({
  value,
  checked,
  on_checked_change,
  children,
  classes = "",
}: CheckboxItemProps) {
  const box = useRef<HTMLInputElement>(null);
  // indeterminate is a property, never an attribute. no deps: a click on the
  // row can reset it behind react's back, so every commit sets it again
  useLayoutEffect(() => {
    if (box.current) box.current.indeterminate = checked === "mixed";
  });
  return (
    <ArkMenu.CheckboxItem
      value={value}
      checked={checked === true}
      onCheckedChange={on_checked_change}
      // zag knows only true and false
      aria-checked={checked === "mixed" ? "mixed" : checked}
      // typeahead reads valueText, which zag defaults to the value
      valueText={typeof children === "string" ? children : undefined}
      className={`${check_class} ${tone_class.neutral} ${classes}`}
    >
      <span className="lead-1lh">
        <input
          ref={box}
          type="checkbox"
          className="checkbox pointer-events-none"
          checked={checked === true}
          readOnly
          tabIndex={-1}
          aria-hidden="true"
        />
      </span>
      <span className="min-inline-0 flex-1">{children}</span>
    </ArkMenu.CheckboxItem>
  );
}

/** the rows of a long list, which scroll inside the panel's 24rem while the
 *  rows before it (an "All" row and a separator) stay put. a hairline shows at
 *  its top while rows are scrolled under it, its 1px taken back by the margin;
 *  under forced colors a separator before it draws that line instead. the arrow
 *  keys, Home, End and typeahead bring the row they highlight into view. */
export function MenuScroller({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  // zag scrolls only the panel itself, and only for the keyboard: the panel
  // carries data-pointer while the pointer drives the highlight
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const watch = new MutationObserver((changes) => {
      if (el.closest("[data-pointer]")) return;
      for (const { target } of changes)
        if (
          target instanceof HTMLElement &&
          target.hasAttribute("data-highlighted")
        )
          into_view(el, target);
    });
    watch.observe(el, {
      subtree: true,
      attributes: true,
      attributeFilter: ["data-highlighted"],
    });
    return () => watch.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      role="presentation"
      data-menu-scroller=""
      className="-mbs-px grid min-block-0 gap-0.5 overflow-y-auto overscroll-contain border-bs border-hairline [scrollbar-width:thin] scroll-edge-self forced-colors:[[role=separator]+&]:mbs-0 forced-colors:[[role=separator]+&]:border-bs-0"
    >
      {children}
    </div>
  );
}

/** scrolls `scroller` just enough to show `row` under its top edge, and nothing
 *  around it */
const into_view = (scroller: HTMLElement, row: HTMLElement) => {
  const s = scroller.getBoundingClientRect();
  const r = row.getBoundingClientRect();
  const top = s.top + scroller.clientTop;
  if (r.top < top) scroller.scrollTop -= top - r.top;
  else if (r.bottom > s.bottom) scroller.scrollTop += r.bottom - s.bottom;
};

/** rows under a label: a `role="group"` named by it. straight after another
 *  group its label sits 20px under that one's last row, so it reads as a
 *  heading and not as one more row. */
export function MenuGroup({
  label,
  children,
}: {
  /** the group's label, xs and semibold in sentence case, gray-11 */
  label: string;
  children: ReactNode;
}) {
  return (
    <ArkMenu.ItemGroup className="grid gap-0.5 [:where([role=group])+&]:mbs-2.5">
      <ArkMenu.ItemGroupLabel className="px-2 pbs-2 pbe-1 text-xs font-semibold text-gray-11">
        {label}
      </ArkMenu.ItemGroupLabel>
      {children}
    </ArkMenu.ItemGroup>
  );
}

/** room between two groups, nothing drawn: 16px, 24px on a touch screen, whose
 *  rows are taller, and kept in a panel whose `MenuScroller` gives way. forced
 *  colors leave the groups no other mark, so there it draws a line through its
 *  middle. */
export function MenuSeparator() {
  return (
    <ArkMenu.Separator className="m-0 block-(--menu-gap) shrink-0 border-0 [--menu-gap:--spacing(4)] pointer-coarse:[--menu-gap:--spacing(6)] forced-colors:mbs-[calc(var(--menu-gap)/2)] forced-colors:block-[calc(var(--menu-gap)/2)] forced-colors:border-bs forced-colors:border-[CanvasText]" />
  );
}

/** text at the top of the menu that is not a row: who is signed in. the
 *  arrow keys pass over it; its text is the panel's accessible description. */
export function MenuHeader({
  title,
  meta,
}: {
  /** a name, sm and semibold */
  title: ReactNode;
  /** a second line, xs gray-11: an email, an organization */
  meta?: ReactNode;
}) {
  const slot = useContext(HeaderContext);
  useLayoutEffect(() => {
    if (!slot) return;
    slot.set_shown(true);
    return () => slot.set_shown(false);
  }, [slot]);
  return (
    <div id={slot?.id} role="presentation" className="grid p-2">
      <span className="min-inline-0 truncate text-sm font-semibold">
        {title}
      </span>
      {meta && (
        <span className="min-inline-0 truncate text-xs text-gray-11">
          {meta}
        </span>
      )}
    </div>
  );
}
