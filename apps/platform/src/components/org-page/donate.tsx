import type { Ref } from "react";
import { Link } from "react-router";

interface IDonateLink {
  /** the donate route; the caller's, never built here */
  to: string;
  /** the hero's Donate takes one, so the header can tell when it has left */
  ref?: Ref<HTMLAnchorElement>;
  on_click?: never;
}

/** a Donate that opens the page's own donation dialog */
interface IDonateAction {
  on_click: () => void;
  to?: never;
  ref?: never;
}

type IDonateButton = (IDonateLink | IDonateAction) & {
  /** lg in the hero */
  size?: "md" | "lg";
  classes?: string;
};

/** the Donate button, filled */
export function DonateButton({
  size = "md",
  classes = "",
  ...target
}: IDonateButton) {
  const className = `btn btn-primary ${size === "lg" ? "btn-lg" : ""} ${classes}`;
  if (target.on_click) {
    return (
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={target.on_click}
        className={className}
      >
        Donate
      </button>
    );
  }
  return (
    <Link ref={target.ref} to={target.to} className={className}>
      Donate
    </Link>
  );
}
