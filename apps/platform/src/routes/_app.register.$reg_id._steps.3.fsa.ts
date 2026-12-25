import { type ActionFunctionArgs, href, redirect } from "react-router";
import { steps } from "@/reg/routes";

/** an open tab of an earlier version posts its agreement here, and is sent to
 * the documents step. */
export const action = ({ params }: ActionFunctionArgs) =>
  redirect(
    `${href("/register/:reg_id", { reg_id: params.reg_id ?? "" })}/${steps.fs_docs}`
  );
