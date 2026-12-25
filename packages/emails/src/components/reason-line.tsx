import { flat_colors } from "@better-giving/brand/flat";
import type { ReactNode } from "react";

export interface IReasonLine {
  children: ReactNode;
}

/** a layout's `reason`, set in the footer's own small muted type */
export function ReasonLine({ children }: IReasonLine) {
  return (
    <span style={{ fontSize: 13, color: flat_colors.gray_11 }}>{children}</span>
  );
}
