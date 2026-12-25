import { Modal } from "@better-giving/ui";
import type { ModalSize } from "@better-giving/ui/helpers";
import type { PropsWithChildren } from "react";
import { useNavigate } from "react-router";

interface IRouteModal extends PropsWithChildren {
  /** navigate target on close — default ".." (parent route) */
  to?: string;
  classes?: string;
  /** content-box geometry tier. defaults to `sm` (512px). */
  size?: ModalSize;
  /**
   * the dialog's accessible name, read to screen readers only. without it the
   * dialog is named by the first `h1`–`h6` in its content.
   */
  title?: string;
  /** holds the dialog open against Escape and outside clicks, e.g. mid-submit */
  busy?: boolean;
}

/**
 * route-as-modal wrapper: a `Modal` open for as long as its route is, closing
 * by navigating up. the navigation unmounts it, so it has no exit animation.
 * caller passes surface/layout/padding through `classes`; geometry comes from
 * `size`.
 */
export function RouteModal({ to = "..", ...props }: IRouteModal) {
  const navigate = useNavigate();
  return (
    <Modal
      {...props}
      open
      onClose={() => navigate(to, { replace: true, preventScrollReset: true })}
    />
  );
}
