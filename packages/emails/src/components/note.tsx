import { flat_colors } from "@better-giving/brand/flat";
import type { CSSProperties, ReactNode } from "react";

export interface INote {
  children: ReactNode;
}

/** what qualifies a value, on its own line under it */
export function Note({ children }: INote) {
  // the room below keeps it nearer to its value than to the next row
  return <div style={{ ...note_text, marginBottom: 4 }}>{children}</div>;
}

export const note_text: CSSProperties = {
  marginTop: 2,
  fontSize: 12,
  lineHeight: "16px",
  fontWeight: 400,
  color: flat_colors.gray_11,
};
