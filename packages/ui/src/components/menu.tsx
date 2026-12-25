import {
  MenuContent,
  MenuGroupLabel,
  MenuTrigger,
  Menu as UiMenu,
  MenuCheckboxItem as UiMenuCheckboxItem,
  MenuGroup as UiMenuGroup,
  MenuItem as UiMenuItem,
} from "@ui-sdk/react/menu";
import {
  createContext,
  type ReactElement,
  type ReactNode,
  type Ref,
  type RefObject,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Link, type LinkProps } from "react-router";
import { held_anchor, read_anchor } from "../helpers/held-anchor";
import { popup_anim, popup_text } from "./popup";

/** full literal class strings, never composed: tailwind v4 is a jit over
 *  source text. the panel is the floating shell (popover fill, hairline edge,
 *  floating shadow, card corner) at 8px in, at most 24rem tall and never
 *  taller than the viewport less 16px: past that a `MenuScroller` in it
 *  scrolls, or the panel itself does. a grid's rows never shrink under its max
 *  height, so with a scroller the panel is a flex column, the same stack, whose
 *  scroller does. */
const content_class = `${popup_anim} ${popup_text} grid has-[>[data-menu-scroller]]:flex has-[>[data-menu-scroller]]:flex-col max-block-[min(--spacing(96),calc(100dvh-(--spacing(4))))] overflow-y-auto overscroll-contain gap-0.5 rounded-card border border-hairline bg-popover p-2 text-gray-12 shadow-floating outline-none`;
/** 12rem to 20rem wide, and never wider than the viewport less 16px */
const own_width =
  "inline-max min-inline-48 max-inline-[min(--spacing(80),calc(100vw-(--spacing(4))))]";
/** the anchor's width, measured at each placement */
const anchor_width = "inline-(--anchor-width)";

/** UI SDK focuses and highlights a row under the pointer and under the arrow
 *  keys alike (`data-highlighted`). the ring is the keyboard's, 2px inside the
 *  row: the panel carries `data-pointer` from the pointer's last move or press
 *  until the next key. a disabled row is never highlighted. */
const row_states = [
  "[outline-style:none]",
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

/** a press outside gives focus back to the trigger, even from a field or a
 *  button, where the library would leave it. not when the press opened another
 *  popup, which has taken focus by the next frame. */
const return_focus = (trigger: HTMLElement | null) =>
  requestAnimationFrame(() => {
    const popup = document.activeElement?.closest(
      "[popover], dialog, [role=dialog]"
    );
    if (!popup || popup.contains(trigger))
      trigger?.focus({ preventScroll: true });
  });

/** the header's id, which describes the panel, and its presence */
type HeaderSlot = { id: string; set_shown: (shown: boolean) => void };
const HeaderContext = createContext<HeaderSlot | null>(null);

/** `close_on_select`, which UI SDK takes on each row */
const CloseContext = createContext(true);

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
   *  and `aria-controls`; the panel is named by it. with `aria-disabled` or
   *  `is_loading` on this element no press or key opens the menu, and an open
   *  one stays open. */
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

/** a menu of actions on UI SDK, drawn beside its trigger in the browser's top
 *  layer: a card's `overflow: hidden` never clips it. the arrow keys, Home and
 *  End move the highlight and skip disabled rows, typing jumps to a label,
 *  Enter and Space select, Escape and Tab close it and focus returns to the
 *  trigger. */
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
  const header_id = useId();
  const [described, set_described] = useState(false);
  const [header] = useState<HeaderSlot>(() => ({
    id: header_id,
    set_shown: set_described,
  }));
  const button = useRef<HTMLButtonElement>(null);
  const hold = useRef(held_anchor());
  // each opening starts afresh, one the app asks for too. a cleanup runs before
  // the effects of the same commit, so before the panel is placed
  useLayoutEffect(() => {
    if (shown) return;
    return () => {
      hold.current = held_anchor();
    };
  }, [shown]);
  // an open panel's anchor can change (a row's at a breakpoint), and it is read
  // at each frame while the panel is open
  const latest = useRef({ anchor, hold_place });
  useLayoutEffect(() => {
    latest.current = { anchor, hold_place };
  });
  const [placed_by] = useState(() => ({
    getBoundingClientRect: () => {
      const el = latest.current.anchor?.current ?? button.current;
      if (!el) return new DOMRect();
      if (!latest.current.hold_place) return el.getBoundingClientRect();
      const now = read_anchor(el);
      // the menu opens on the press, with its trigger still drawn 1px down
      now.box.y -=
        Number.parseFloat(getComputedStyle(el).translate.split(" ")[1]) || 0;
      const { x, y, width, height } = hold.current(now);
      return new DOMRect(x, y, width, height);
    },
  }));
  const set = (next: boolean) => {
    set_open(next);
    onOpenChange?.(next);
  };
  const button_ref = useCallback(
    (el: HTMLButtonElement | null) => {
      button.current = el;
      if (typeof ref === "function") ref(el);
      else if (ref) ref.current = el;
    },
    [ref]
  );
  // `is_loading` is `Button`'s and `BareIconButton`'s, which write their
  // `aria-disabled` inside
  const { "aria-disabled": aria_disabled, is_loading } = trigger.props as {
    "aria-disabled"?: boolean | "true" | "false";
    is_loading?: boolean;
  };
  const [side, align] = placement.split("-") as [
    "top" | "bottom",
    "start" | "end",
  ];
  return (
    <UiMenu
      open={shown}
      onOpenChange={(next, { reason, cancel }) => {
        // a menu stays open while the reader looks at another window
        if (reason === "window-blur") return cancel();
        if (reason === "outside-press") return_focus(button.current);
        set(next);
      }}
      // the ends stop, and a press outside reaches what it lands on
      loop={false}
      modal={false}
    >
      {/* before the trigger: tailwind's `space-y-*` and `divide-y` leave out a
          parent's last child, and that stays the trigger */}
      <MenuContent
        side={side}
        align={align}
        sideOffset={4}
        anchor={anchor || hold_place ? placed_by : undefined}
        // a panel on both edges of its anchor is not moved off them to keep
        // 8px from the screen's edge
        collisionPadding={anchor ? 0 : undefined}
        className={`${content_class} ${anchor ? anchor_width : own_width} ${classes}`}
        // the header is no row, so the reader's menu mode skips it: its
        // text reaches the reader as the panel's description
        aria-describedby={described ? header_id : undefined}
        // the library's own is what had focus when the app opened the menu
        finalFocus={() => button.current}
        aria-label={label}
        onPointerMove={(e) => {
          e.currentTarget.dataset.pointer = "";
        }}
        onPointerDown={(e) => {
          e.currentTarget.dataset.pointer = "";
        }}
        // Tab closes, focus back on the trigger: the library would let it move
        // on to the next control
        onKeyDown={(e) => {
          delete e.currentTarget.dataset.pointer;
          if (e.key !== "Tab") return;
          e.preventDefault();
          set(false);
        }}
      >
        <CloseContext value={close_on_select}>
          <HeaderContext value={header}>{children}</HeaderContext>
        </CloseContext>
      </MenuContent>
      <MenuTrigger
        ref={button_ref}
        render={trigger}
        // the library opens on the press and on the arrow keys, which a button
        // that stops its click lets through. not a refusal in `onOpenChange`:
        // it has recorded the press by then, and would skip the next Enter
        disabled={
          is_loading === true ||
          aria_disabled === true ||
          aria_disabled === "true"
        }
        // `aria-disabled`, not `disabled`: focus and the tooltip stay
        focusableWhenDisabled
      />
    </UiMenu>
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
  const closeOnSelect = useContext(CloseContext);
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
  // no part of the library's: its arrow keys, typeahead and pointer stop on a
  // disabled row, and this one they pass by
  if (disabled)
    return (
      // biome-ignore lint/a11y/useFocusableInteractive: no key reaches it
      <div
        role="menuitem"
        aria-disabled="true"
        data-disabled=""
        className={className}
      >
        {body}
      </div>
    );
  return (
    <UiMenuItem
      value={value}
      closeOnSelect={closeOnSelect}
      // no return: the library waits on a promise and keeps its error, so the
      // menu would stay open and a failure never reach the page
      onSelect={() => {
        act?.();
      }}
      render={
        to !== undefined ? (
          <Link to={to} />
        ) : href !== undefined ? (
          // biome-ignore lint/a11y/useAnchorContent: the row's label is its content
          <a href={href} />
        ) : undefined
      }
      className={className}
    >
      {body}
    </UiMenuItem>
  );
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
  const closeOnSelect = useContext(CloseContext);
  const box = useRef<HTMLInputElement>(null);
  // indeterminate is a property, never an attribute. no deps: a click on the
  // row can reset it behind react's back, so every commit sets it again
  useLayoutEffect(() => {
    if (box.current) box.current.indeterminate = checked === "mixed";
  });
  return (
    <UiMenuCheckboxItem
      value={value}
      checked={checked === true}
      onCheckedChange={(next) => on_checked_change(next)}
      closeOnSelect={closeOnSelect}
      // the library knows only true and false, and drops an aria-checked it is
      // passed
      render={(row) => (
        // biome-ignore lint/a11y/useAriaPropsSupportedByRole: its role is in `row`
        <div
          {...row}
          aria-checked={checked === "mixed" ? "mixed" : row["aria-checked"]}
        />
      )}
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
    </UiMenuCheckboxItem>
  );
}

/** the rows of a long list, which scroll inside the panel's 24rem while the
 *  rows before it (an "All" row and a separator) stay put. the arrow keys,
 *  Home, End and typeahead bring the row they highlight into view. */
export function MenuScroller({ children }: { children: ReactNode }) {
  return (
    <div
      role="presentation"
      data-menu-scroller=""
      className="grid min-block-0 gap-0.5 overflow-y-auto overscroll-contain [scrollbar-width:thin]"
    >
      {children}
    </div>
  );
}

/** rows under a label: a `role="group"` named by it. */
export function MenuGroup({
  label,
  children,
}: {
  /** the group's label, xs and bold on the label tracking, gray-11 */
  label: string;
  children: ReactNode;
}) {
  return (
    <UiMenuGroup className="grid gap-0.5">
      <MenuGroupLabel className="px-2 pbs-2 pbe-1 text-xs font-bold tracking-label text-gray-11 uppercase">
        {label}
      </MenuGroupLabel>
      {children}
    </UiMenuGroup>
  );
}

/** a 1px hairline between rows, 4px clear above and below. it keeps its 1px
 *  in a panel whose `MenuScroller` gives way. */
export function MenuSeparator() {
  return <hr className="my-1 block-px shrink-0 border-0 bg-hairline" />;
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
