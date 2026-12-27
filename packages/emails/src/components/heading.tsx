import type { PropsWithChildren } from "react";

export type SectionHeadingProps = PropsWithChildren<{
  /** sits right under an `Hr`, which brings its own space */
  under_rule?: boolean;
}>;

export function SectionHeading({ under_rule, children }: SectionHeadingProps) {
  return (
    <h2
      style={{
        fontSize: 16,
        lineHeight: "24px",
        fontWeight: 600,
        margin: `${under_rule ? 20 : 28}px 0 4px`,
      }}
    >
      {children}
    </h2>
  );
}
