import {
  type ComboboxOpenChangeReason,
  createComboboxController,
} from "@ui-sdk/react/combobox";
import {
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  useEffect,
  useRef,
  useState,
} from "react";

interface Args<T> {
  rows: readonly T[];
  /** the first picked row, highlighted as the popup opens */
  picked: T | undefined;
  /** what was typed; empty when the text is a value's label */
  query: string;
  on_open?: () => void;
}

type OpenDetails = {
  reason: ComboboxOpenChangeReason;
  event?: Event;
  cancel: () => void;
};

/** what both comboboxes' popups do past UI SDK's own: which presses and focus
 * moves leave it open, the row it opens on, and Home and End. */
export function use_popup<T, Multiple extends boolean>(p: Args<T>) {
  const [controller] = useState(() => createComboboxController<T, Multiple>());
  const [open, set_open] = useState(false);
  // state, not a ref: the popup is placed by the element
  const [control, set_control] = useState<HTMLDivElement | null>(null);
  const content_ref = useRef<HTMLDivElement>(null);

  // closing drops the typed text, so the popup stays open through a press or
  // focus that lands in the control or the popup, focus that lands nowhere (a
  // phone's keyboard put away to see the rows) and a switch to another window.
  // Tab and the trigger still close it
  const stays = (reason: ComboboxOpenChangeReason, event?: Event) => {
    if (reason === "window-blur") return true;
    // Shift+Tab may land on a tag: the focus that follows settles it
    if (reason === "focus-out" && event instanceof KeyboardEvent)
      return event.shiftKey;
    if (reason === "focus-out" && event instanceof FocusEvent) {
      const to = event.relatedTarget;
      if (!(to instanceof Node)) return true;
      return !!control?.contains(to) || !!content_ref.current?.contains(to);
    }
    const to = reason === "outside-press" ? event?.target : null;
    return to instanceof Node && !!control?.contains(to);
  };

  const picked_ref = useRef<T | null>(null);
  picked_ref.current = p.query ? null : (p.picked ?? null);
  useEffect(() => {
    if (open && picked_ref.current !== null)
      controller.highlight(picked_ref.current);
  }, [open, controller]);

  return {
    controller,
    open,
    control,
    set_control,
    content_ref,
    on_open_change: (next: boolean, d: OpenDetails) => {
      if (!next && stays(d.reason, d.event)) return d.cancel();
      set_open(next);
      if (next) p.on_open?.();
    },
    /** UI SDK hears focus leave the input only, not a tag or the popup. */
    on_blur: (e: ReactFocusEvent) => {
      controller.close({ reason: "focus-out", event: e.nativeEvent });
    },
    /** UI SDK leaves Home and End to the text cursor; with the popup open they
     * jump, as the arrows step. */
    on_key_down: (e: ReactKeyboardEvent) => {
      if (!open || (e.key !== "Home" && e.key !== "End")) return;
      if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
      const to = e.key === "Home" ? p.rows[0] : p.rows.at(-1);
      if (to === undefined) return;
      e.preventDefault();
      controller.highlight(to);
    },
  };
}
