import type {
  ActionFunctionArgs,
  LoaderFunctionArgs,
  Params,
} from "react-router";
import { safeParse } from "valibot";
import { get_session, to_auth } from "#/.server/auth";
import { resp } from "@/helpers/https";
import { $int_gte1 } from "@/npo/schema";
import { db } from "$/pg/db";
import { user_reaches_npo } from "$/pg/queries/npo-access";

interface IChecked {
  req: Request;
  params: Params<string>;
  id: number;
  email: string;
  user_id: string;
  is_admin: boolean;
}

/** the check for an api route that serves a nonprofit's admin data: staff,
 * or an account that reaches the nonprofit */
export const admin_checks = async ({
  request,
  params,
  url,
}: LoaderFunctionArgs | ActionFunctionArgs): Promise<Response | IChecked> => {
  const p = safeParse($int_gte1, params.id);
  if (p.issues) throw resp.status(400, p.issues[0].message);
  const id = p.output;
  const { user } = await get_session(request);
  if (!user) return to_auth(url);

  if (user.role !== "admin") {
    if (!(await user_reaches_npo(db, user.id, id))) return resp.status(403);
  }

  return {
    req: request,
    params,
    id,
    email: user.email,
    user_id: user.id,
    is_admin: user.role === "admin",
  };
};

export const is_resp = (x: any): x is Response => x instanceof Response;
