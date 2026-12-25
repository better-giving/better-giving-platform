import {
  TooltipArrow,
  TooltipContent,
  TooltipTrigger,
  Tooltip as UiTooltip,
} from "@ui-sdk/react/tooltip";
import {
  type ComponentProps,
  cloneElement,
  createContext,
  type FocusEvent,
  Fragment,
  isValidElement,
  type ReactNode,
  use,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { popup_anim, popup_shell, popup_text } from "./popup";

// no-op: `Content` draws the arrow itself, as `Tooltip` knows whether the tip
// has one. callers may render `<Arrow />`; it renders nothing.
export function Arrow() {
  return null;
}

/** where `Tooltip` puts the `Content` it is given */
interface Placement {
  side: "bottom" | "inline-end";
  sideOffset: number;
  arrow: boolean;
  anchor?: { getBoundingClientRect: () => DOMRect };
  dir?: string;
  /** gone at once, with no exit: a menu took its place */
  gone?: boolean;
}
const PlacementContext = createContext<Placement | null>(null);

export function Content({
  className = "",
  children,
  ...props
}: ComponentProps<"div">) {
  const { arrow, gone, ...placement } = use(PlacementContext) ?? UNDER;
  return (
    <TooltipContent
      // a span: the tip is drawn beside its trigger, which may sit in a <p>,
      // where a div ends the paragraph in server markup
      render={<span />}
      // off the pointer: the tip sits inside whatever its trigger sits in, so
      // a click on it would press a label or a table row
      className={`${popup_anim} ${popup_shell} ${popup_text} pointer-events-none ${gone ? "hidden " : ""}${className}`}
      {...placement}
      {...props}
    >
      {arrow && (
        // turned so its top and left sides face out; `dir` keeps its start
        // side on the left in a right-to-left page
        <TooltipArrow
          render={<span />}
          dir="ltr"
          className="absolute -inset-bs-1.5 size-2.5 rotate-45 border-bs border-s border-hairline bg-popover data-[side=top]:inset-bs-auto data-[side=top]:-inset-be-1.5 data-[side=top]:rotate-225"
        />
      )}
      {children}
    </TooltipContent>
  );
}

// 4px from the trigger to the arrow's box, and the 5px of that box that sits
// outside the tip
const UNDER: Placement = { side: "bottom", sideOffset: 9, arrow: true };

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
  const trigger_ref = useRef<HTMLButtonElement>(null);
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
  if (open && menu_open) set_open(false);

  // focus or a press opened the tip, or came to one hover had opened
  const holds_escape = useRef(false);
  const hold = {
    // capture: the library skips our `onClick` when the child's own cancels
    // the click
    onClickCapture: () => {
      holds_escape.current = true;
    },
    onFocus: (event: FocusEvent) => {
      if (event.currentTarget.matches(":focus-visible"))
        holds_escape.current = true;
    },
    // a hovered tip outlives the focus
    onBlur: () => {
      holds_escape.current = false;
    },
  };
  useEffect(() => {
    if (!open) return;
    // the library's own Escape uses up the key for every tip, so a dialog
    // around one that only hover opened would stay open, and it lets the
    // page's handlers hear the key a focused tip used. it listens on the
    // document and the trigger: the window hears the key first
    const on_escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      if (holds_escape.current) {
        event.preventDefault();
        event.stopPropagation();
      }
      // closed before the library hears the key: it gives Escape to the
      // topmost part still open
      flushSync(() => set_open(false));
    };
    window.addEventListener("keydown", on_escape, true);
    return () => window.removeEventListener("keydown", on_escape, true);
  }, [open]);

  const [rail] = useState<Placement>(() => ({
    side: "inline-end",
    sideOffset: 8,
    arrow: false,
    anchor: { getBoundingClientRect: () => aside_rect(trigger_ref.current) },
  }));

  useEffect(() => {
    const el = trigger_ref.current;
    // cast: not every consumer's tsconfig (design-sync) carries vite's ImportMeta types
    const dev = (import.meta as { env?: { DEV?: boolean } }).env?.DEV;
    if (!dev || !el || as_child) return;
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
  }, [as_child]);

  const own_text = as_child ? "" : squash(text_of(props.children));
  const tip_text = squash(
    text_of(
      isValidElement<{ children?: ReactNode }>(props.tip)
        ? props.tip.props.children
        : props.tip
    )
  );

  return (
    <UiTooltip
      open={open}
      onOpenChange={(next, details) => {
        if (next && menu_open) return details.cancel();
        if (next) holds_escape.current = details.reason !== "trigger-hover";
        set_open(next);
      }}
      delay={50}
      closeDelay={150}
      // a press opens the tip of a trigger that only informs, and leaves an
      // open one as it is
      toggleable={!props.close_on_press && !open}
      closeOnPress={!!props.close_on_press}
      // a tip that repeats the trigger's name is that name, or a screen reader
      // would say it twice
      type={
        tip_text && child?.["aria-label"] === tip_text ? "label" : "description"
      }
    >
      {/* before the trigger: tailwind's `space-y-*` and `divide-y` leave out a
          parent's last child, and that stays the trigger */}
      <PlacementContext
        value={{
          ...(props.side === "inline-end"
            ? { ...rail, dir: child?.dir }
            : UNDER),
          gone: menu_open,
        }}
      >
        {props.tip}
      </PlacementContext>
      {as_child ? (
        <TooltipTrigger
          ref={trigger_ref}
          {...hold}
          render={with_type(props.children)}
        />
      ) : (
        <TooltipTrigger
          ref={trigger_ref}
          {...hold}
          className={wrap_trigger}
          // a hidden label, not aria-label: an ancestor named through its own
          // aria-labelledby (a radio's label) skips a nested labelledby, so the
          // fallback stays out of its name.
          aria-labelledby={own_text ? undefined : name_id}
        >
          {!own_text && (
            <span id={name_id} hidden>
              More info
            </span>
          )}
          {props.children}
        </TooltipTrigger>
      )}
    </UiTooltip>
  );
}

/** the library gives a trigger with no `type` of its own type="button", which
 *  would stop a form's button from submitting it and turn an input into a
 *  button: a native child is given the type the browser would */
function with_type(child: React.JSX.Element) {
  const type = { button: "submit", input: "text" }[child.type as string];
  if (!type || child.props.type) return child;
  return cloneElement(child, { type });
}

/** the trigger's box, at the width of the `<aside>` it sits in, whose padding
 *  would otherwise put the tip over the rail. outside one, the trigger itself */
function aside_rect(trigger: HTMLElement | null) {
  if (!trigger) return new DOMRect();
  const { y, height } = trigger.getBoundingClientRect();
  const { x, width } = (
    trigger.closest("aside") ?? trigger
  ).getBoundingClientRect();
  return new DOMRect(x, y, width, height);
}
