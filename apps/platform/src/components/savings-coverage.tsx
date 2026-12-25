import type { ReactNode } from "react";
import { href, Link } from "react-router";

interface ICoverageLink {
  children?: ReactNode;
}

/** goes on, or right beside, every claim that Savings are FDIC-insured */
export function CoverageLink({
  children = "How coverage works",
}: ICoverageLink) {
  return (
    <Link
      to={{ pathname: href("/security-policy"), hash: "savings" }}
      className="link underline"
    >
      {children}
    </Link>
  );
}

export function SavingsCoverage() {
  return (
    <>
      Savings are held in FDIC-insured accounts (limits apply). <CoverageLink />
    </>
  );
}
