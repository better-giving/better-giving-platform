import { flat_colors } from "@better-giving/brand/flat";
import type { CSSProperties, ReactNode } from "react";
import { label_text } from "./key-value";
import { note_text } from "./note";
import { TextColon } from "./text-colon";

type Kind = "name" | "label" | "subtotal" | "total";

export interface ISumLine {
  /**
   * `name`: the label in full ink, such as a payee's name.
   * `label`: the label in the gray of a `KeyValue`'s.
   * `subtotal`, `total`: set under a rule; `total` closes the sum
   */
  kind: Kind;
  label: string;
  /** what the line is for, under its label */
  note?: string;
  /** more about the line, in the label's column */
  detail?: ReactNode;
  value: ReactNode;
  /** nothing sits between it and its heading, so it takes no rule */
  alone?: boolean;
}

const body: CSSProperties = { fontSize: 14, lineHeight: "20px" };
const total: CSSProperties = { lineHeight: "24px", fontWeight: 600 };

const label_style: Record<Kind, CSSProperties> = {
  name: body,
  label: label_text,
  subtotal: { ...body, lineHeight: "24px" },
  total: { ...total, fontSize: 16 },
};

const value_style: Record<Kind, CSSProperties> = {
  name: body,
  label: body,
  subtotal: { ...body, lineHeight: "24px" },
  total: { ...total, fontSize: 18 },
};

/** one line of a sum: what it is on the left, the figure on the email's right
 * edge, where its text and rules end */
export function SumLine({ kind, label, note, detail, value, alone }: ISumLine) {
  const ruled = (kind === "subtotal" || kind === "total") && !alone;
  const cell: CSSProperties = {
    verticalAlign: "baseline",
    borderTop: ruled ? `1px solid ${flat_colors.border}` : undefined,
  };
  const top = ruled ? 8 : 2;
  // what sits under a label stays nearer to it than to the next line
  const bottom = note || detail ? 6 : 2;
  return (
    // a table each: the text part starts a new line per table, not per row
    <table
      role="presentation"
      width="100%"
      border={0}
      cellPadding={0}
      cellSpacing={0}
      style={{ marginTop: ruled ? 7 : 0 }}
    >
      <tbody>
        <tr>
          <td
            style={{
              ...cell,
              ...label_style[kind],
              padding: `${top}px 24px ${detail ? 0 : bottom}px 0`,
            }}
          >
            {label}
            {note && (
              <>
                {/* not `Note`: the text part would end a line after a block,
                    and leave the figure on one of its own */}
                <br />
                <span style={{ ...note_text, display: "block" }}>{note}</span>
              </>
            )}
            <TextColon />
          </td>
          <td
            align="right"
            rowSpan={detail ? 2 : undefined}
            style={{
              ...cell,
              ...value_style[kind],
              padding: `${top}px 0 ${bottom}px`,
              textAlign: "right",
              whiteSpace: "nowrap",
              fontVariantNumeric: "tabular-nums",
            }}
          >
            {value}
          </td>
        </tr>
        {/* a row of its own: the text part reads cells in order, so the figure
            follows its label */}
        {detail && (
          <tr>
            <td style={{ padding: `0 24px ${bottom}px 0` }}>{detail}</td>
          </tr>
        )}
      </tbody>
    </table>
  );
}
