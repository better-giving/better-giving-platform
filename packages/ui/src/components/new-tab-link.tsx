import type React from "react";

/** the package's exported `ExtLink`: a bare anchor, styled by its caller. the
 * registry's part of the same name, `ext-link.tsx`, draws its own cue */
export function ExtLink({
  children,
  ...props
}: Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "target" | "rel">) {
  return (
    <a {...props} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}
