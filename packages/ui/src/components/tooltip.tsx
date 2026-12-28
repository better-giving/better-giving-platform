import { Portal } from "@ark-ui/react/portal";
import { Tooltip as ArkTooltip } from "@ark-ui/react/tooltip";
import {
  type ComponentProps,
  type FocusEvent,
  Fragment,
  isValidElement,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { use_theme_host } from "../helpers/theme-host";
import { popup_anim, popup_shell } from "./popup";

// no-op: the arrow is rendered by `Tooltip` itself
// as a sibling of `Content` inside `Positioner` (the only structure ark-ui
// will position via popper). callers may render `<Arrow />`; it
// renders nothing.
export function Arrow() {
  return null;
}

export function Content({
  className = "",
  ...props
}: ComponentProps<typeof ArkTooltip.Content>) {
  return (
    <ArkTooltip.Content
      className={`${popup_anim} ${popup_shell} ${className}`}
      {...props}
    />
  );
}

// a child of one of these tags is focusable and named on its own, so it becomes
// the trigger itself; anything else (an svg, a span) is wrapped in a button.
const FOCUSABLE = new Set(["button", "a", "input", "select", "textarea"]);
const INTERACTIVE = "button, a[href], input, select, textarea, [tabindex]";

// the ring goes on the glyph, not the button: a glyph positioned `absolute`
// leaves its wrapping button with no box to outline.
// the `::after` overlays a 24px hit area (the minimum target) centred on the button
// without growing the line it sits in. it needs the button positioned, which
// would re-anchor an `absolute` glyph — so that glyph keeps its own box.
const wrap_trigger = [
  "outline-0 focus-visible:*:outline-2 focus-visible:*:outline-ring focus-visible:*:outline-offset-2",
  "not-has-[>.absolute]:relative not-has-[>.absolute]:after:absolute",
  "after:top-1/2 after:left-1/2 after:-translate-x-1/2 after:-translate-y-1/2",
  "after:size-6 after:min-inline-full after:min-block-full",
].join(" ");

const BLOCK = new Set(["p", "div", "li", "br", "ul", "ol"]);

// text a node renders, read off the element tree: a component's output is
// unknowable before it renders, so it contributes nothing (icons included).
function text_of(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return `${node}`;
  if (Array.isArray(node)) return node.map(text_of).join("");
  if (!isValidElement<{ children?: ReactNode }>(node)) return "";
  if (node.type === Fragment) return text_of(node.props.children);
  if (typeof node.type !== "string") return "";
  const inner = text_of(node.props.children);
  return BLOCK.has(node.type) ? ` ${inner} ` : inner;
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

interface Props {
  /** must be wrapped by Content */
  tip: ReactNode;
  /** a button, link or input element is the trigger itself; anything else is
   * wrapped in a button named by its own text, or "More info" when it has none,
   * and described by the tip's text. never put a wrapped child inside an
   * `<a>`/`<button>` (e.g. `VerifiedIcon` in a linked name). */
  children: React.JSX.Element;
  /** "child" makes a component that renders its own button or link the trigger
   * (it must spread the props it is given onto that element); defaults to
   * "child" for a native focusable element and "wrap" for anything else */
  trigger?: "wrap" | "child";
  /** where the tip opens: under the trigger, 4px off with its arrow
   *  (`block-end`), or 8px past the inline end of the `<aside>` the trigger
   *  sits in, level with the trigger and with no arrow (`inline-end`).
   *  outside an aside, `inline-end` is 8px past the trigger. it suits an
   *  icon-only rail's tips.
   *  @default "block-end" */
  side?: "block-end" | "inline-end";
  /** a press on a trigger that acts (a button that does something) leaves no
   *  tip behind: it closes it, and it stays shut until the pointer comes
   *  back. by default a press opens the tip, which is how a touch user, with
   *  no hover, reads one on a trigger that only informs.
   *  @default false */
  close_on_press?: boolean;
}
export function Tooltip(props: Props) {
  const [open, set_open] = useState(false);
  const name_id = useId();
  const desc_id = useId();
  const wrap_ref = useRef<HTMLButtonElement>(null);
  const theme = use_theme_host(open);
  const rail = props.side === "inline-end";
  const as_child =
    props.trigger === "child" ||
    (props.trigger === undefined &&
      typeof props.children.type === "string" &&
      FOCUSABLE.has(props.children.type));
  const child = as_child
    ? (props.children.props as ComponentProps<"button">)
    : undefined;
  // Keep the trigger mounted for focus return. A menu owns the space
  // beside its button until it closes, even on a fresh hover.
  const menu_open =
    child?.["aria-haspopup"] === "menu" &&
    (child["aria-expanded"] === true || child["aria-expanded"] === "true");
  // A direct move from another tip lets Zag set aria-describedby before
  // it asks to open. Skip that move but keep listening for pointer exits
  // so the first hover after an outside click still works.
  const skip_hover = (event: PointerEvent) => {
    if (menu_open) event.preventDefault();
  };
  // zag writes its own `dir` (ltr by default) onto the trigger, so the trigger's
  // computed direction is not the page's: a `dir` the caller put on a child
  // trigger wins, else the trigger's parent says
  const own_dir = child?.dir;
  // zag's placement is physical and its `dir` defaults to ltr: placement and
  // `dir` are both set from the trigger's direction, read as the tip opens and
  // again when a `dir`, `style` or `class` changes while it is open
  const [rtl, set_rtl] = useState(false);
  // zag measures the anchor long after this render, so `getAnchorRect` reads
  // `rtl` from this ref, never the value of the render that set it up
  const rtl_ref = useRef(rtl);
  rtl_ref.current = rtl;
  // focus or a press opened the tip, or came to one hover had opened
  const holds_escape = useRef(false);
  const press = () => {
    holds_escape.current = true;
    show(!props.close_on_press);
  };
  const focus = (event: FocusEvent) => {
    if (event.currentTarget.matches(":focus-visible"))
      holds_escape.current = true;
  };
  // not left to `show`: zag asks for no close when the focus opened no tip
  const blur = () => {
    holds_escape.current = false;
  };
  const show = (next: boolean) => {
    if (!next) holds_escape.current = false;
    if (next) {
      if (menu_open) return;
      theme.place();
      if (rail && theme.anchor.current)
        set_rtl(is_rtl(theme.anchor.current, own_dir));
    }
    set_open(next);
  };
  const shown = open && !menu_open;
  useEffect(() => {
    if (!shown) return;
    // zag's own Escape handling is off (`closeOnEscape`): it would let a dialog
    // around the trigger close along with a tip that focus opened, and keep the
    // key from the page even when only hover opened the tip. zag's dialog
    // listens on the document from before the tip opened: only the window hears
    // the key ahead of it
    const on_escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      if (holds_escape.current) {
        event.preventDefault();
        event.stopPropagation();
      }
      holds_escape.current = false;
      set_open(false);
    };
    window.addEventListener("keydown", on_escape, true);
    return () => window.removeEventListener("keydown", on_escape, true);
  }, [shown]);
  // a menu opened from the keyboard sends no click, so its trigger's tip would
  // come back as the menu closes
  useEffect(() => {
    if (!menu_open) return;
    holds_escape.current = false;
    set_open(false);
  }, [menu_open]);
  // the machine builds its positioning effect, with its placement, as the tip
  // opens, and `reposition` only adds a one-shot beside it that the old
  // effect overrides the next time it updates (a resize, or the trigger
  // moving; a scroll closes the tip). `setTriggerValue` sends an event that
  // takes an open machine through closing and straight back to open, which
  // builds the effect again from the placement of this render; a null value
  // leaves the trigger value as it is
  const api_ref = useRef<{ setTriggerValue: (v: null) => void } | null>(null);
  // the direction the open tip was built with; null while closed
  const built_rtl = useRef<boolean | null>(null);
  useEffect(() => {
    if (!open || !rail) {
      built_rtl.current = null;
      return;
    }
    // the render that opens it is the one the machine builds from
    if (built_rtl.current === null) built_rtl.current = rtl;
    if (built_rtl.current === rtl) return;
    built_rtl.current = rtl;
    api_ref.current?.setTriggerValue(null);
  }, [open, rail, rtl]);
  useEffect(() => {
    const el = theme.anchor.current;
    if (!open || !rail || !el) return;
    const sync = () => set_rtl(is_rtl(el, own_dir));
    // a changed child `dir` restarts this effect, and the old observer's
    // record of that write is dropped by `disconnect()` or read with the old
    // `own_dir`: so read it once here, with the new one
    sync();
    const watch = new MutationObserver(sync);
    watch.observe(document, {
      subtree: true,
      attributes: true,
      attributeFilter: ["dir", "style", "class"],
    });
    return () => watch.disconnect();
  }, [open, rail, theme.anchor, own_dir]);
  const anchor_ref = useCallback(
    (el: HTMLElement | null) => {
      theme.anchor.current = el;
    },
    [theme.anchor]
  );
  const wrap_anchor_ref = useCallback(
    (el: HTMLButtonElement | null) => {
      wrap_ref.current = el;
      theme.anchor.current = el;
    },
    [theme.anchor]
  );

  useEffect(() => {
    const el = wrap_ref.current;
    // cast: not every consumer's tsconfig (design-sync) carries vite's ImportMeta types
    const dev = (import.meta as { env?: { DEV?: boolean } }).env?.DEV;
    if (!dev || !el) return;
    if (el.querySelector(INTERACTIVE)) {
      console.warn(
        'Tooltip wrapped a child that renders its own interactive element in a second button; pass trigger="child".',
        el
      );
    }
    if (el.parentElement?.closest("a[href], button")) {
      console.warn(
        "Tooltip's button sits inside a link or button; move the Tooltip outside it.",
        el
      );
    }
  }, []);

  // a part that makes the child its own trigger (a menu's, a dialog's close)
  // gives it that part's id, which the child's props carry over zag's; zag
  // finds the anchor by id, so it is told that one or places the tip at 0,0
  const child_id = child?.id;
  const own_text = as_child ? "" : squash(text_of(props.children));
  const tip_text = squash(
    text_of(
      isValidElement<{ children?: ReactNode }>(props.tip)
        ? props.tip.props.children
        : props.tip
    )
  );

  return (
    <ArkTooltip.Root
      {...(typeof child_id === "string" && { ids: { trigger: child_id } })}
      // ark's types leave `dir` to its LocaleProvider, but Root hands it to zag
      {...(rail && { dir: rtl ? "rtl" : "ltr" })}
      open={shown}
      onOpenChange={(e) => show(e.open)}
      openDelay={50}
      closeOnEscape={false}
      closeOnClick={false}
      // unmount positioner (and arrow) once content's exit animation ends,
      // otherwise the arrow lingers after content hides.
      lazyMount
      unmountOnExit
      // fixed: a theme scope may clip with overflow, where body never did
      positioning={
        rail
          ? {
              placement: rtl ? "left" : "right",
              gutter: 8,
              getAnchorRect: (el) => aside_rect(el, rtl_ref.current),
              strategy: "fixed",
            }
          : { gutter: 4, strategy: "fixed" }
      }
    >
      <ArkTooltip.Context>
        {(api) => {
          api_ref.current = api;
          return null;
        }}
      </ArkTooltip.Context>
      {as_child ? (
        <ArkTooltip.Trigger
          ref={anchor_ref}
          onClick={press}
          onFocus={focus}
          onBlur={blur}
          onPointerOver={skip_hover}
          onPointerMove={skip_hover}
          asChild
        >
          {props.children}
        </ArkTooltip.Trigger>
      ) : (
        <ArkTooltip.Trigger
          ref={wrap_anchor_ref}
          type="button"
          onClick={press}
          onFocus={focus}
          onBlur={blur}
          className={wrap_trigger}
          // a hidden label, not aria-label: an ancestor named through its own
          // aria-labelledby (a radio's label) skips a nested labelledby, so the
          // fallback stays out of its name.
          aria-labelledby={own_text ? undefined : name_id}
          // zag describes the trigger by the content only while it is open,
          // and the content is unmounted when closed — so the description is a
          // hidden copy of the tip's text. a tip whose text sits in components
          // has no copy and keeps zag's open-only description.
          aria-describedby={tip_text ? desc_id : undefined}
        >
          {props.children}
        </ArkTooltip.Trigger>
      )}
      {!as_child && !own_text && (
        <span id={name_id} hidden>
          More info
        </span>
      )}
      {!as_child && tip_text && (
        <span id={desc_id} hidden>
          {tip_text}
        </span>
      )}
      {/* in the trigger's theme scope, so a themed area's tip keeps its look */}
      {!menu_open && (
        <Portal container={theme.host}>
          {/* zag copies the positioner's z-index from its first child, which
              is the arrow (auto), so the layer is set here: it beats zag's
              inline z-index, and a tip in a dialog or drawer clears it */}
          <ArkTooltip.Positioner className="z-floating! [--arrow-size:10px] [--arrow-background:var(--popover)]">
            {!rail && (
              <ArkTooltip.Arrow>
                {/* zag turns the tip so its top and start sides face out */}
                <ArkTooltip.ArrowTip className="border-bs border-s border-hairline" />
              </ArkTooltip.Arrow>
            )}
            {props.tip}
          </ArkTooltip.Positioner>
        </Portal>
      )}
    </ArkTooltip.Root>
  );
}

const is_rtl = (el: Element, own: unknown) =>
  own === "rtl" || own === "ltr"
    ? own === "rtl"
    : getComputedStyle(el.parentElement ?? el).direction === "rtl";

/** the trigger's box, stretched to the inline end of the `<aside>` it sits
 *  in, whose padding would otherwise put the tip over the rail. outside one,
 *  the trigger itself */
function aside_rect(trigger: unknown, rtl: boolean) {
  if (!(trigger instanceof HTMLElement)) return null;
  const el = trigger.getBoundingClientRect();
  const rail = (trigger.closest("aside") ?? trigger).getBoundingClientRect();
  return rtl
    ? { x: rail.left, y: el.y, width: el.right - rail.left, height: el.height }
    : { x: el.x, y: el.y, width: rail.right - el.x, height: el.height };
}
