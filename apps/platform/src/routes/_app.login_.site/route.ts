import { href, redirect } from "react-router";

/** a sign-in tab opened on an older deploy links here, or submits its form
 * here: both go to the sign-in page */
export const loader = () => redirect(href("/login"));
export const action = loader;
