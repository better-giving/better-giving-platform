import { flat_colors } from "@better-giving/brand/flat";
import type { CSSProperties, ReactNode } from "react";
import { label_text } from "./key-value";
import { note_text } from "./note";
import { TextColon } from "./text-colon";

type Kind = "name" | "label" | "subtotal" | "total";

export interface ISumLine {
  /**
   * `name`: the label is a payee.
   * `label`: the label is our own word for the figure.
   * `subtotal`, `total`: set under a rule; `total` closes the sum
   */
  kind: Kind;
  label: string;
  /** what the payee's line is for, under its name */
  note?: string;
  /** more about the payee, in the same column */
  detail?: ReactNode;
  value: ReactNode;
  /** has no line above it to add up, so takes no rule */
  alone?: boolean;
  /** the figures' shared right edge */
  max_width: number;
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

/** one line of a sum: what it is on the left, the figure on the right edge */
export function SumLine({
  kind,
  label,
  note,
  detail,
  value,
  alone,
  max_width,
}: ISumLine) {
  const ruled = (kind === "subtotal" || kind === "total") && !alone;
  const cell: CSSProperties = {
    verticalAlign: "baseline",
    borderTop: ruled ? `1px solid ${flat_colors.border}` : undefined,
  };
  const top = ruled ? 11 : 5;
  return (
    // a table each: the text part starts a new line per table, not per row
    <table
      role="presentation"
      width="100%"
      border={0}
      cellPadding={0}
      cellSpacing={0}
      style={{ maxWidth: max_width, marginTop: ruled ? 7 : 0 }}
    >
      <tbody>
        <tr>
          <td
            style={{
              ...cell,
              ...label_style[kind],
              padding: `${top}px 24px 5px 0`,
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
            {detail}
          </td>
          <td
            align="right"
            style={{
              ...cell,
              ...value_style[kind],
              padding: `${top}px 0 5px`,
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
