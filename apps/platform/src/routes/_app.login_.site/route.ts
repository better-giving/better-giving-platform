import { href, redirect } from "react-router";

/** retired: the "sign in with your hosted site" step is gone, but an open
 * sign-in tab from an older deploy still links here (skew protection) */
export const loader = () => redirect(href("/login"));
