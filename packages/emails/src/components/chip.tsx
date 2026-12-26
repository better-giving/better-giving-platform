import { flat_colors } from "@better-giving/brand/flat";

export interface IChip {
  children: string;
}

/**
 * a currency code or a stock ticker, tinted so it reads apart from a number
 * beside it. the caller puts a real space between the two: the text part has
 * no tint.
 */
export function Chip({ children }: IChip) {
  return (
    <code
      style={{
        fontFamily: "monospace",
        fontSize: 12,
        fontWeight: 400,
        color: flat_colors.primary,
        backgroundColor: flat_colors.secondary,
        padding: "1px 5px",
        borderRadius: 4,
        whiteSpace: "nowrap",
      }}
    >
      {children}
    </code>
  );
}
