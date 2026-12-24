import { type ActionFunctionArgs, href, redirect } from "react-router";
import { steps } from "@/reg/routes";

/** the agreement used to be signed from step 3. a tab opened back then still
 * posts here, and goes to the step as it is now. */
export const action = ({ params }: ActionFunctionArgs) =>
  redirect(
    `${href("/register/:reg_id", { reg_id: params.reg_id ?? "" })}/${steps.fs_docs}`
  );
