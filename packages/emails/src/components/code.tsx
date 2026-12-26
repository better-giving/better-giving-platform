import type { ReactNode } from "react";

export interface ICode {
  /** an id, or a link around one */
  children: ReactNode;
}

/** a value the reader matches or copies exactly: an id, an ein, a period */
export function Code({ children }: ICode) {
  return (
    <code style={{ fontFamily: "monospace", fontSize: 13 }}>{children}</code>
  );
}
