import { href, redirect } from "react-router";

/** retired: sign-in through a hosted site is gone, but live sites still link
 * "Sign in to better.giving" here, so it answers with the platform sign-in
 * rather than a 404 */
export const loader = () => redirect(href("/login"));
