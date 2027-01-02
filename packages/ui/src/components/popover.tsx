import { Popover as ArkPopover } from "@ark-ui/react/popover";
import { Portal } from "@ark-ui/react/portal";
import {
  type ReactElement,
  type ReactNode,
  type Ref,
  useCallback,
  useId,
  useLayoutEffect,
  useState,
} from "react";
import { use_theme_host } from "../helpers/theme-host";
import { popup_anim, popup_shell } from "./popup";

type Placement =
  | "bottom"
  | "bottom-start"
  | "bottom-end"
  | "top"
  | "top-start"
  | "top-end";

// full literal class strings, never composed: tailwind v4 is a jit over source text
const content_class = `${popup_anim} ${popup_shell} inline-max max-inline-[min(var(--available-width,100%),100%)] outline-none`;

const is_rtl = (el: Element, own: unknown) =>
  own === "rtl" || own === "ltr"
    ? own === "rtl"
    : getComputedStyle(el.parentElement ?? el).direction === "rtl";

type Props = {
  /** the button that opens the popover: one element that spreads the props it
   *  gets onto its `<button>` (a `BareIconButton` with `tip={false}`, a
   *  `Button`, or a native `<button type="button">`). it gets
   *  `aria-haspopup="dialog"`, `aria-expanded` and `aria-controls`. */
  trigger: ReactElement;
  /** the popover body: read-only detail rows, grids, icons and tabular
   *  figures, or short interactive content. */
  children: ReactNode;
  /** where the panel opens, 4px past its 10px arrow (9px from the trigger):
   *  centred under the trigger by default, flipping above when room runs out
   *  and clamping 16px clear of the viewport edges.
   *  @default "bottom" */
  placement?: Placement;
  /** controlled open state, with `onOpenChange`. */
  open?: boolean;
  /** initial open state when uncontrolled. @default false */
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** optional visible heading rendered in `ArkPopover.Title` and wired to
   *  `aria-labelledby`. */
  title?: ReactNode;
  /** accessible name for the popover dialog when there is no visible `title`.
   *  when neither `title`, `aria-label` nor `aria-labelledby` is set, the
   *  trigger names the dialog. */
  "aria-label"?: string;
  /** id of a heading inside `children` that names the dialog. */
  "aria-labelledby"?: string;
  /** appended last, on the panel (for width cap or type size; never a padding,
   *  fill or edge). */
  classes?: string;
  /** the trigger, as a ref. */
  ref?: Ref<HTMLButtonElement>;
};

/** a click-opened anchored popover on Ark UI, always rendered in a portal: an
 *  ancestor with `overflow-x: auto` or `overflow: hidden` never clips it.
 *  click, Enter or Space on the trigger toggles it; pressing Escape or
 *  clicking outside closes it (returning focus to the trigger unless another
 *  focusable control took focus). */
export function Popover({
  trigger,
  children,
  placement = "bottom",
  open,
  defaultOpen = false,
  onOpenChange,
  title,
  "aria-label": aria_label,
  "aria-labelledby": aria_labelledby,
  classes = "",
  ref,
}: Props) {
  const [is_open, set_open] = useState(defaultOpen);
  const shown = open ?? is_open;
  const theme = use_theme_host(shown);
  const [rtl, set_rtl] = useState(false);
  const fallback_id = useId();
  const title_id = useId();
  const trigger_props = trigger.props as { id?: unknown; dir?: unknown };
  const trigger_id =
    typeof trigger_props.id === "string" ? trigger_props.id : fallback_id;
  const own_dir = trigger_props.dir;

  const anchor_ref = useCallback(
    (el: HTMLButtonElement | null) => {
      theme.anchor.current = el;
      if (typeof ref === "function") ref(el);
      else if (ref) ref.current = el;
    },
    [ref, theme.anchor]
  );

  // zag stamps `dir="ltr"` by default unless `dir` is passed; read direction
  // from the trigger or its ancestors on mount and keep it synced while open
  useLayoutEffect(() => {
    const el = theme.anchor.current;
    if (!el) return;
    const sync = () => set_rtl(is_rtl(el, own_dir));
    sync();
    if (!shown) return;
    const watch = new MutationObserver(sync);
    watch.observe(document, {
      subtree: true,
      attributes: true,
      attributeFilter: ["dir", "style", "class"],
    });
    return () => watch.disconnect();
  }, [shown, own_dir, theme.anchor]);

  // zag checks for a title element once on initial mount, before lazyMount
  // renders Content, so wire aria-labelledby explicitly for title as well
  const name_props = title
    ? { "aria-labelledby": title_id }
    : aria_labelledby
      ? { "aria-labelledby": aria_labelledby }
      : aria_label
        ? { "aria-label": aria_label, "aria-labelledby": undefined }
        : { "aria-labelledby": trigger_id };

  return (
    <ArkPopover.Root
      ids={{ trigger: trigger_id, title: title_id }}
      // ark's types leave `dir` to its LocaleProvider, but Root hands it to zag
      {...({ dir: rtl ? "rtl" : "ltr" } as Record<string, unknown>)}
      open={shown}
      onOpenChange={(d) => {
        if (d.open) {
          theme.place();
          if (theme.anchor.current)
            set_rtl(is_rtl(theme.anchor.current, own_dir));
        }
        if (open === undefined) set_open(d.open);
        onOpenChange?.(d.open);
      }}
      // fixed: a theme scope or scrolling table may clip with overflow
      positioning={{
        placement,
        gutter: 4,
        overflowPadding: 16,
        arrowPadding: 12,
        strategy: "fixed",
      }}
      lazyMount
      unmountOnExit
    >
      <ArkPopover.Trigger ref={anchor_ref} asChild>
        {trigger}
      </ArkPopover.Trigger>
      <Portal container={theme.host}>
        <ArkPopover.Positioner className="z-floating! min-inline-0! max-inline-[calc(100%-(--spacing(8)))] [--arrow-size:10px] [--arrow-background:var(--popover)]">
          <ArkPopover.Content
            className={`${content_class} ${classes}`}
            {...name_props}
          >
            <ArkPopover.Arrow>
              {/* zag rotates the square by fixed angles regardless of dir, so
                  physical top and left borders always face out toward the trigger */}
              <ArkPopover.ArrowTip className="border-t border-l border-hairline" />
            </ArkPopover.Arrow>
            {title && (
              <ArkPopover.Title className="mbe-2 text-sm font-semibold text-gray-12">
                {title}
              </ArkPopover.Title>
            )}
            {children}
          </ArkPopover.Content>
        </ArkPopover.Positioner>
      </Portal>
    </ArkPopover.Root>
  );
}
