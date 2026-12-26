import { flat_colors } from "@better-giving/brand/flat";
import type { CSSProperties, PropsWithChildren, ReactNode } from "react";
import { Note } from "./note";
import { TextColon } from "./text-colon";

export interface IKeyValue {
  label: string;
  value: ReactNode;
  /** qualifies the value, on its own line under it */
  note?: string;
}

/** a label in the one label column, its value beside it */
export function KeyValue({ label, value, note }: IKeyValue) {
  return (
    // a table each: the text part starts a new line per table, not per row
    <table
      role="presentation"
      width="100%"
      border={0}
      cellPadding={0}
      cellSpacing={0}
      style={{ tableLayout: "fixed" }}
    >
      <tbody>
        <tr>
          <td
            width={128}
            style={{
              ...label_text,
              padding: "5px 16px 5px 0",
              verticalAlign: "baseline",
            }}
          >
            {label}
            <TextColon />
          </td>
          <td
            style={{
              padding: "5px 0",
              verticalAlign: "baseline",
              fontSize: 14,
              lineHeight: "20px",
              overflowWrap: "anywhere",
              // for clients that don't know "anywhere"
              wordBreak: "break-word",
            }}
          >
            {value}
            {note && <Note>{note}</Note>}
          </td>
        </tr>
      </tbody>
    </table>
  );
}

export const label_text: CSSProperties = {
  fontSize: 13,
  lineHeight: "20px",
  color: flat_colors.gray_11,
};

export type KeyValuesProps = PropsWithChildren<{
  /** default sits between paragraphs; "0 0 …" under a heading */
  margin?: string;
}>;

/** a run of `KeyValue` rows */
export function KeyValues({ margin = "11px 0", children }: KeyValuesProps) {
  return <div style={{ margin }}>{children}</div>;
}
