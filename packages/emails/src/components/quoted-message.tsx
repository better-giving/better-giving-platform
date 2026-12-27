import { flat_colors } from "@better-giving/brand/flat";
import { Fragment } from "react";
import { Text } from "react-email";

export interface IQuotedMessage {
  /** as its writer typed it, not blank */
  children: string;
  /** default sits between paragraphs */
  margin?: string;
}

/**
 * what one person wrote to another, on its own neutral fill so it reads apart
 * from our words. plain text: line breaks are kept and an address in it is not
 * made a link. a reason that something failed goes in `ErrorBand`.
 */
export function QuotedMessage({ children, margin }: IQuotedMessage) {
  const lines = children.trim().split(/\r\n|\r|\n/);
  return (
    <Text
      style={{
        backgroundColor: flat_colors.gray_3,
        color: flat_colors.gray_12,
        padding: "20px",
        ...(margin && { margin }),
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

export interface ITitledMessage extends Omit<IQuotedMessage, "margin"> {
  /** says who wrote it */
  title: string;
  /** sits right under an `Hr`, which brings its own space */
  under_rule?: boolean;
}

/** a quoted message under a heading of its own */
export function TitledMessage({ title, under_rule, children }: ITitledMessage) {
  return (
    <>
      <h2
        style={{
          fontSize: 14,
          lineHeight: "20px",
          fontWeight: 600,
          margin: `${under_rule ? 20 : 28}px 0 8px`,
        }}
      >
        {title}
      </h2>
      <QuotedMessage margin="0 0 20px">{children}</QuotedMessage>
    </>
  );
}
