import { createContext, type MiddlewareFunction } from "react-router";
import { safeParse } from "valibot";
import { resp } from "@/helpers/https";
import { $int_gte1 } from "@/npo/schema";
import { db } from "$/pg/db";
import { user_reaches_npo } from "$/pg/queries/npo-access";
import { auth } from "./auth";
import { to_auth } from "./to-auth";

export type AuthUser = NonNullable<
  Awaited<ReturnType<typeof auth.api.getSession>>
>["user"];

export const user_ctx = createContext<AuthUser>();

export const auth_mdlwr: MiddlewareFunction = async (
  { request, context, url },
  next
) => {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) throw to_auth(url);
  context.set(user_ctx, session.user);
  return next();
};

export const admin_mdlwr: MiddlewareFunction = async ({ context }, next) => {
  const user = context.get(user_ctx);
  if (user.role !== "admin") throw resp.status(403);
  return next();
};

export const admin_ctx = createContext<number>();

export const npo_admin_mdlwr: MiddlewareFunction = async (
  { params, context },
  next
) => {
  const user = context.get(user_ctx);
  const p = safeParse($int_gte1, params.id);
  if (p.issues) throw resp.status(400, p.issues[0].message);
  const id = p.output;

  if (user.role !== "admin") {
    // a membership row, or for a hosted nonprofit its site's member list
    if (!(await user_reaches_npo(db, user.id, id))) throw resp.status(403);
  }

  context.set(admin_ctx, id);
  return next();
};
