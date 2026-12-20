import { href, redirect } from "react-router";

/** retired: a hosted-site sign-in begun before the removal still returns
 * here, so it lands on the platform sign-in; its `code`/`state` are dropped
 * since nothing can finish that flow now */
export const loader = () => redirect(href("/login"));
