import { href, redirect } from "react-router";

/** a hosted-site sign-in started on an older deploy returns here: it goes to
 * the sign-in page, without its `code` and `state`, which nothing here can
 * exchange */
export const loader = () => redirect(href("/login"));
