import { flat_colors } from "@better-giving/brand/flat";
import { Fragment } from "react";
import { Text } from "react-email";

export interface IQuotedMessage {
  /** as its writer typed it, not blank */
  children: string;
}

/**
 * what one person wrote to another, on its own neutral fill so it reads apart
 * from our words. plain text: line breaks are kept and an address in it is not
 * made a link. a reason that something failed goes in `ErrorBand`.
 */
export function QuotedMessage({ children }: IQuotedMessage) {
  const lines = children.trim().split(/\r\n|\r|\n/);
  return (
    <Text
      style={{
        backgroundColor: flat_colors.gray_3,
        color: flat_colors.gray_12,
        padding: "20px",
        overflowWrap: "anywhere",
        // for clients that don't know "anywhere"
        wordBreak: "break-word",
      }}
    >
      {lines.map((line, i) => (
        <Fragment key={i}>
          {i > 0 && <br />}
          {line}
        </Fragment>
      ))}
    </Text>
  );
}
