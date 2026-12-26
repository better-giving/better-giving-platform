import { href, redirect } from "react-router";

/** live sites link "Sign in to better.giving" here, so this address has to
 * answer: it goes to the sign-in page */
export const loader = () => redirect(href("/login"));
