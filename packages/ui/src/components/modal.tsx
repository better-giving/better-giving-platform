import {
  Dialog,
  DialogBackdrop,
  DialogContent,
  DialogTitle,
} from "@ui-sdk/react/dialog";
import {
  type PropsWithChildren,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { BodyPortal } from "../helpers/body-portal";
import { focus_into } from "../helpers/dialog-focus";
import { name_from_heading } from "../helpers/dialog-name";
import {
  dialog_return_target,
  settle_return_target,
} from "../helpers/ejected-focus";
import { type ModalSize, modal_box } from "../helpers/modal-box";
import { watch_stripe_challenge } from "./stripe-challenge";

interface Props extends PropsWithChildren {
  classes?: string;
  /**
   * content-box geometry tier. defaults to `sm` (512px).
   *
   * `"none"` is for a dialog that is not a centered content box — the
   * dashboard's edge-anchored sidebar drawer, its only user. it brings its own
   * position and size through `classes` and takes only the stacking context
   * from here. prefer a tier.
   */
  size?: ModalSize | "none";
  open: boolean;
  onClose: () => void;
  /**
   * fired once the close animation has finished, as the content unmounts.
   * for a caller that owns this dialog's own mount and has to hold it until
   * then.
   */
  onExitComplete?: () => void;
  /**
   * the dialog's accessible name, read to screen readers only. without it the
   * dialog is named by the first `h1`–`h6` in its content.
   */
  title?: string;
  /**
   * holds the dialog open against Escape and outside clicks, e.g. mid-submit.
   * a `DialogClose` in the content, or the caller's own close controls, still
   * close it — those stay the caller's to disable.
   */
  busy?: boolean;
  /**
   * while open, a stripe 3ds or financial connections frame that stripe
   * appends to `document.body` stays on body and stays usable over this
   * dialog: clicks reach it, focus is not pulled back, and escape or a scrim
   * click does not close. off unless a caller opts in — other dialogs leave
   * those frames to the page.
   */
  adoptStripeChallenge?: boolean;
  /**
   * where focus goes at close when the element that had it at open has since
   * left the document (a row the dialog's own action removed, a list reload
   * that remounted it), or nothing had it. called once per close, against the
   * DOM as it stands then; never while that element is still connected. an
   * element that isn't focusable on its own (a table cell, a heading) holds a
   * tab stop only while focused. `null` sends focus to the control nearest to
   * where that element was, or to `<body>` when nothing had it.
   */
  returnFocusFallback?: () => HTMLElement | null;
  /**
   * the element focused when the dialog opens. when it is absent, `null` or
   * can't take focus: what the content focused itself (an `autoFocus`), else
   * the first control a keyboard would reach, else the dialog.
   */
  initialFocusEl?: () => HTMLElement | null;
}
/**
 * the dialog's footer, 24px under the content: its buttons at the end of the
 * row, the secondary first and the primary last. under 640px, where the box
 * is 90% wide (about 289px of content at 375; the sheet fills the viewport),
 * they stack at full width in the same order, so the primary is at the bottom.
 */
export function ModalFoot({
  children,
  classes = "",
}: PropsWithChildren<{ classes?: string }>) {
  return (
    <div className={`mbs-6 flex flex-wrap items-center-safe gap-3 ${classes}`}>
      <div className="ms-auto flex items-center-safe gap-3 max-sm:inline-full max-sm:flex-col max-sm:items-stretch">
        {children}
      </div>
    </div>
  );
}

export function Modal({
  size = "sm",
  busy = false,
  adoptStripeChallenge = false,
  ...props
}: Props) {
  const title_id = useId();
  const content = useRef<HTMLDivElement | null>(null);
  const content_ref = useMemo(() => {
    const name = name_from_heading(title_id);
    return (el: HTMLDivElement | null) => {
      content.current = el;
      return name(el);
    };
  }, [title_id]);
  const [challenge, set_challenge] = useState(false);
  // recorded as it opens, before anything in it takes focus. a form that
  // raised this from its submit handler has its submit button disabled and
  // focus on `<body>`
  const return_to = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (props.open) return_to.current = dialog_return_target();
  }, [props.open]);
  useLayoutEffect(() => {
    if (!props.open || !adoptStripeChallenge) return;
    return watch_stripe_challenge(set_challenge);
  }, [props.open, adoptStripeChallenge]);
  return (
    <Dialog
      open={props.open}
      dismissible={!busy && !challenge}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      onOpenChangeComplete={(open) => {
        if (!open) props.onExitComplete?.();
      }}
    >
      <BodyPortal>
        <DialogBackdrop className="fixed inset-0 bg-overlay z-scrim data-open:animate-overlay-in data-closed:animate-overlay-out" />
        <DialogContent
          ref={content_ref}
          // out of the top layer, so a page's floating parts and a payment
          // frame stay above it by their z-index
          inline
          initialFocus={() => {
            const box = content.current;
            return box && focus_into(box, props.initialFocusEl?.());
          }}
          finalFocus={() =>
            settle_return_target(
              return_to.current,
              content.current,
              props.returnFocusFallback
            )
          }
          className={`data-open:animate-popup-in data-closed:animate-popup-out ${size === "none" ? "z-modal" : modal_box[size]} ${props.classes ?? ""}`}
          // without a title the library names the dialog by a trigger it does
          // not have; name_from_heading writes the attribute instead
          render={(part) => (
            // biome-ignore lint/a11y/useAriaPropsSupportedByRole: its role is in `part`
            <div
              {...part}
              aria-labelledby={props.title && part["aria-labelledby"]}
            />
          )}
        >
          {props.title && (
            <DialogTitle className="sr-only">{props.title}</DialogTitle>
          )}
          {props.children}
        </DialogContent>
      </BodyPortal>
    </Dialog>
  );
}
