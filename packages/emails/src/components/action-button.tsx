import { flat_colors } from "@better-giving/brand/flat";
import { Button } from "react-email";

export interface IActionButton {
  /** full url */
  href: string;
  children: string;
}

/** the one thing an email asks its reader to do */
export function ActionButton({ href, children }: IActionButton) {
  return (
    <Button
      href={href}
      style={{
        display: "block",
        width: "100%",
        textAlign: "center",
        backgroundColor: flat_colors.primary,
        color: flat_colors.primary_fg,
        fontWeight: 600,
        fontSize: 16,
        padding: "14px 0",
        borderRadius: 6,
        margin: "24px 0",
      }}
    >
      {children}
    </Button>
  );
}
