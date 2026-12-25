import {
  TabsList,
  TabsPanel,
  TabsTab,
  Tabs as UiTabs,
} from "@ui-sdk/react/tabs";
import {
  type ComponentProps,
  createContext,
  type KeyboardEvent,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";

/** full literal class strings, never composed: tailwind v4 is a jit over
 *  source text. UI SDK marks the active trigger with `data-selected`. the list
 *  is the `group/list` its tabs read `data-size`, `data-stretch` and
 *  `data-scroll` from, so a tab has no size prop of its own. */
const list_class = "group/list gap-1 border-be border-hairline";
const list_flex = "flex";
const list_stretch = "grid grid-flow-col auto-cols-[minmax(0,1fr)]";
const list_scroll = "flex inline-max min-inline-full";
/** the wrapper a scrolling list sits in. its padding holds the tabs' ring and
 *  the larger hit area (`--tabs-pad`, 4px, or what --ds-hit-target needs past
 *  a 30px tab on a coarse pointer), and the margins take it back so nothing
 *  moves. the fade is the tokens' scroll-fade-x, its 4rem ramp scaled by
 *  0.4375 to the 28px (1.75rem) this row wants, behind the `@supports`
 *  that keeps it off where scroll-driven animation is missing; the scrollbar
 *  is the tokens' `scrollbars` skin, gone on a coarse pointer; forced colors
 *  leave the mask nothing to fade, only tabs to cut, so it goes. */
const scroll_class = [
  "[--tabs-pad:max(0.25rem,calc((var(--ds-hit-target)_-_1.875rem)/2))] -mx-1 -my-(--tabs-pad) px-1 py-(--tabs-pad)",
  "overflow-x-auto overscroll-x-contain scroll-px-7 motion-safe:scroll-smooth scrollbars pointer-coarse:scrollbar-none",
  "supports-[animation-timeline:scroll()]:[mask-image:linear-gradient(to_right,transparent,black_calc(var(--scroll-fade-start)*0.4375),black_calc(100%_-_var(--scroll-fade-end)*0.4375),transparent)]",
  "supports-[animation-timeline:scroll()]:rtl:[mask-image:linear-gradient(to_left,transparent,black_calc(var(--scroll-fade-start)*0.4375),black_calc(100%_-_var(--scroll-fade-end)*0.4375),transparent)]",
  "supports-[animation-timeline:scroll()]:animate-[scroll-fade-x_linear_both] supports-[animation-timeline:scroll()]:[animation-timeline:scroll(self_inline)]",
  "forced-colors:[mask-image:none]!",
].join(" ");
const tab_class = [
  "relative -mbe-px inline-flex min-block-9 items-center-safe border-be-2 border-transparent px-4 py-2",
  "rounded-t text-sm font-semibold text-gray-11 hover:text-gray-12 active:bg-gray-3",
  "data-[selected]:border-primary data-[selected]:text-accent-11",
  // forced colors paint the transparent edge in a system color, which would
  // underline every tab: the others take Canvas, the selected one Highlight.
  // a Canvas edge on the hairline would cut it to ticks between the tabs, so
  // only the selected tab overlaps the hairline there
  "forced-colors:mbe-0 forced-colors:border-[Canvas] forced-colors:data-[selected]:-mbe-px forced-colors:data-[selected]:border-[Highlight]",
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
  "data-disabled:cursor-not-allowed data-disabled:opacity-60",
  // the hit area: --ds-hit-target tall and at least that wide, centered on the
  // tab, drawn size unchanged (44px on a coarse pointer, as button-css does)
  "after:absolute after:content-[''] after:inset-[min(0px,calc((100%_-_var(--ds-hit-target))/2))]",
  "group-data-[size=sm]/list:min-block-0 group-data-[size=sm]/list:px-3 group-data-[size=sm]/list:py-1.5 group-data-[size=sm]/list:text-xs",
  "group-data-[stretch]/list:justify-center-safe group-data-[stretch]/list:px-2 group-data-[stretch]/list:text-center group-data-[stretch]/list:text-balance group-data-[stretch]/list:wrap-anywhere",
  "group-data-[scroll]/list:shrink-0 group-data-[scroll]/list:whitespace-nowrap",
].join(" ");
const panel_class = "pbs-4 focus-visible:outline-2 focus-visible:outline-ring";

/** what the list reads from the set around it */
const TabsContext = createContext<{
  value: string | null;
  select: (value: string) => void;
  vertical: boolean;
  manual: boolean;
  loop: boolean;
} | null>(null);

type RootProps = Omit<ComponentProps<"div">, "className" | "defaultValue"> & {
  /** the selected tab, held by the caller. null selects none. */
  value?: string | null;
  /** the tab selected first; without it none is. */
  defaultValue?: string | null;
  onValueChange?: (details: { value: string }) => void;
  /** the arrow keys that move between tabs: left and right, or up and down.
   *  @default "horizontal" */
  orientation?: "horizontal" | "vertical";
  /** `manual`: an arrow key moves focus, and Enter or Space selects.
   *  @default "automatic" */
  activationMode?: "automatic" | "manual";
  /** arrow keys go on from the last tab to the first. @default true */
  loopFocus?: boolean;
  /** appended last. */
  classes?: string;
};

/** the tab set. uncontrolled with `defaultValue`, controlled with `value` and
 *  `onValueChange`. arrow keys move between tabs, Home and End jump. it holds
 *  the selection itself: UI SDK, left to hold it, selects the first tab when
 *  no other is. */
export function Tabs({
  classes = "",
  value: held,
  defaultValue = null,
  onValueChange,
  orientation = "horizontal",
  activationMode = "automatic",
  loopFocus = true,
  ...props
}: RootProps) {
  const [own, set_own] = useState(defaultValue);
  const value = held === undefined ? own : held;
  const select = (next: string) => {
    if (next === value) return;
    set_own(next);
    onValueChange?.({ value: next });
  };
  return (
    <TabsContext
      value={{
        value,
        select,
        vertical: orientation === "vertical",
        manual: activationMode === "manual",
        loop: loopFocus,
      }}
    >
      <UiTabs
        className={classes}
        {...props}
        value={value}
        orientation={orientation}
        onValueChange={(next, details) => {
          // UI SDK never moves the selection itself: a caller that holds `value`
          // may keep the old one
          details.cancel();
          if (next !== null) select(next);
        }}
      />
    </TabsContext>
  );
}

/** scrolls the selected tab into view inside its own row and nowhere else:
 *  scrollIntoView would also scroll the window and every scrolling ancestor.
 *  rects are physical and scrollLeft is signed under rtl, so one delta serves
 *  both directions. `nearest` moves only a tab cut by an edge or under the
 *  fade (the row's scroll padding); a row that fits does nothing. */
function show_tab(row: HTMLElement, how: "center" | "nearest") {
  if (row.scrollWidth <= row.clientWidth) return;
  const tab = row.querySelector<HTMLElement>(
    '[role="tab"][aria-selected="true"]'
  );
  if (!tab) return;
  const r = row.getBoundingClientRect();
  const t = tab.getBoundingClientRect();
  const cs = getComputedStyle(row);
  const left = r.left + row.clientLeft;
  let delta = 0;
  if (how === "center") {
    delta = (t.left + t.right) / 2 - (left + row.clientWidth / 2);
  } else {
    const lo = left + (Number.parseFloat(cs.scrollPaddingLeft) || 0);
    const hi =
      left + row.clientWidth - (Number.parseFloat(cs.scrollPaddingRight) || 0);
    if (t.left < lo) delta = t.left - lo;
    else if (t.right > hi) delta = t.right - hi;
  }
  if (delta !== 0)
    row.scrollTo({
      left: row.scrollLeft + delta,
      behavior: how === "center" ? "instant" : "auto",
    });
}

type ListProps = Omit<ComponentProps<"div">, "className"> & {
  classes?: string;
  /** `md` is 38px tall at 14px, `sm` 30px at 12px. */
  size?: "md" | "sm";
} & (
    | {
        /** the tabs share the list's width in equal columns. */
        stretch?: boolean;
        scroll?: never;
      }
    | {
        /** the row scrolls sideways when the tabs run out of room. */
        scroll?: boolean;
        stretch?: never;
      }
  );

/** the row of tabs. `classes` lands on its outermost element: the list, or the
 *  scrolling wrapper around it. name it with `aria-label` or `aria-labelledby`. `stretch`
 *  and `scroll` exclude each other in the types; if both reach the DOM, scroll
 *  wins. a scrolling row puts the selected tab in view on mount (centered,
 *  instant) and when the selection changes (the nearest edge). */
export function TabList({
  classes = "",
  size = "md",
  stretch,
  scroll,
  onKeyDown,
  ...props
}: ListProps) {
  const scrolls = scroll === true;
  const stretches = stretch === true && !scrolls;
  const set = useContext(TabsContext);
  if (!set) throw new Error("TabList must be inside Tabs.");
  const { value } = set;
  const wrapper = useRef<HTMLDivElement>(null);
  const mounted = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: it runs when the selected tab changes, which it reads from the DOM
  useEffect(() => {
    const row = wrapper.current;
    if (!row) return;
    if (mounted.current) return show_tab(row, "nearest");
    // measuring the row starts the label faces loading, and the tabs widen
    // when they land: center again then
    show_tab(row, "center");
    let live = true;
    document.fonts?.ready.then(() => live && show_tab(row, "center"));
    return () => {
      live = false;
    };
  }, [value]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  /** UI SDK's arrow keys stop on a disabled tab; these pass over it. a key
   *  taken here is not handled again there. */
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(e);
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    const tabs = [
      ...e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]'),
    ];
    const from = tabs.indexOf(e.target as HTMLElement);
    if (from < 0) return;
    const before = tabs.slice(0, from);
    const after = tabs.slice(from + 1);
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    const [back, on] = set.vertical
      ? ["ArrowUp", "ArrowDown"]
      : rtl
        ? ["ArrowRight", "ArrowLeft"]
        : ["ArrowLeft", "ArrowRight"];
    // the tabs in the order the key tries them
    let order: HTMLElement[];
    if (e.key === "Home") order = tabs;
    else if (e.key === "End") order = tabs.reverse();
    else if (e.key === on) order = [...after, ...(set.loop ? before : [])];
    else if (e.key === back)
      order = [...before.reverse(), ...(set.loop ? after.reverse() : [])];
    else return;
    e.preventDefault();
    const next = order.find((tab) => tab.ariaDisabled !== "true");
    if (!next) return;
    next.focus();
    if (!set.manual) set.select(next.dataset.value as string);
  };
  const list = (
    <TabsList
      className={`${list_class} ${scrolls ? list_scroll : stretches ? list_stretch : list_flex}${scrolls ? "" : ` ${classes}`}`}
      data-size={size}
      data-stretch={stretches ? "" : undefined}
      data-scroll={scrolls ? "" : undefined}
      onKeyDown={move}
      {...props}
    />
  );
  return scrolls ? (
    <div ref={wrapper} className={`${scroll_class} ${classes}`}>
      {list}
    </div>
  ) : (
    list
  );
}

type TabProps = Omit<ComponentProps<"button">, "className" | "value"> & {
  value: string;
  classes?: string;
  children?: ReactNode;
};

export function Tab({ classes = "", ...props }: TabProps) {
  return (
    <TabsTab
      className={`${tab_class} ${classes}`}
      data-value={props.value}
      {...props}
    />
  );
}

type PanelProps = Omit<ComponentProps<"div">, "className"> & {
  /** the `value` of the tab that shows this panel. */
  value: string;
  /** false takes the panel out of the page while its tab is not selected, and
   *  what was typed in it goes too. @default true */
  keepMounted?: boolean;
  classes?: string;
};

export function TabPanel({
  classes = "",
  keepMounted = true,
  ...props
}: PanelProps) {
  return (
    <TabsPanel
      className={`${panel_class} ${classes}`}
      keepMounted={keepMounted}
      {...props}
    />
  );
}
