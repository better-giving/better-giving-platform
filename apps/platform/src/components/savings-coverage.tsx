import { href, Link } from "react-router";

/** goes right beside every claim that Savings are FDIC-insured */
export function CoverageLink() {
  return (
    <Link
      to={{ pathname: href("/security-policy"), hash: "savings" }}
      className="link underline"
    >
      How coverage works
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
