import { href, redirect } from "react-router";

// the page generalized to /platform/donations. js from an older deploy still
// carries `<Link to="/platform/refunds">`, and skew protection here is a
// redirect rather than a 404.
export const loader = () => redirect(href("/platform/donations"));
