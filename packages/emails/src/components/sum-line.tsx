import { flat_colors } from "@better-giving/brand/flat";
import type { CSSProperties, ReactNode } from "react";
import { label_text } from "./key-value";
import { TextColon } from "./text-colon";

type Kind = "label" | "subtotal" | "total";

export interface ISumLine {
  /**
   * `label`: the label in the gray of a `KeyValue`'s.
   * `subtotal`, `total`: set under a rule; `total` closes the sum
   */
  kind: Kind;
  label: string;
  value: ReactNode;
}

const body: CSSProperties = { fontSize: 14, lineHeight: "20px" };
const total: CSSProperties = { lineHeight: "24px", fontWeight: 600 };

const label_style: Record<Kind, CSSProperties> = {
  label: label_text,
  subtotal: { ...body, lineHeight: "24px" },
  total: { ...total, fontSize: 16 },
};

const value_style: Record<Kind, CSSProperties> = {
  label: body,
  subtotal: { ...body, lineHeight: "24px" },
  total: { ...total, fontSize: 18 },
};

/** one line of a sum: what it is on the left, the figure on the email's right
 * edge, where its text and rules end */
export function SumLine({ kind, label, value }: ISumLine) {
  const ruled = kind !== "label";
  const cell: CSSProperties = {
    verticalAlign: "baseline",
    borderTop: ruled ? `1px solid ${flat_colors.border}` : undefined,
  };
  const top = ruled ? 8 : 2;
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
              padding: `${top}px 24px 2px 0`,
            }}
          >
            {label}
            <TextColon />
          </td>
          <td
            align="right"
            style={{
              ...cell,
              ...value_style[kind],
              padding: `${top}px 0 2px`,
              textAlign: "right",
              whiteSpace: "nowrap",
              fontVariantNumeric: "tabular-nums",
            }}
          >
            {value}
          </td>
        </tr>
      </tbody>
    </table>
  );
}
