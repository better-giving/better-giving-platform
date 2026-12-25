import { createContext, type MiddlewareFunction, redirect } from "react-router";
import { safeParse } from "valibot";
import { login_url } from "#/helpers/login-url";
import { resp } from "@/helpers/https";
import { $int_gte1 } from "@/npo/schema";
import { steps } from "@/reg/routes";
import { site_host } from "$/hosting/label";
import { db } from "$/pg/db";
import {
  held_application,
  opened_site_label,
  user_reaches_npo,
} from "$/pg/queries/npo-access";
import { auth } from "./auth";
import { to_auth } from "./to-auth";

export type AuthUser = NonNullable<
  Awaited<ReturnType<typeof auth.api.getSession>>
>["user"];

export const user_ctx = createContext<AuthUser>();

const session_mdlwr =
  (signed_out: (from: URL) => Response): MiddlewareFunction =>
  async ({ request, context, url }, next) => {
    const session = await auth.api.getSession({ headers: request.headers });
    if (!session) throw signed_out(url);
    context.set(user_ctx, session.user);
    return next();
  };

export const auth_mdlwr = session_mdlwr(to_auth);

/** `auth_mdlwr` for a page meant for existing accounts: a signed-out visitor is
 * sent to `/login`, not `/signup` */
export const login_mdlwr = session_mdlwr((from) =>
  redirect(login_url(from.pathname + from.search))
);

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

/** the one check of the `admin.$id` layout. staff open every nonprofit's
 * admin. for anyone else, a hosted nonprofit's admin is its own site once that
 * site has opened, so any admin URL of it goes there. before then an account
 * that reaches the nonprofit gets in, the applicant of a nonprofit held shut
 * until its site is ready is sent to the application in review, and anyone
 * else is refused */
export const admin_layout_mdlwr: MiddlewareFunction = async (args, next) => {
  const { request, context, params, url } = args;
  const p = safeParse($int_gte1, params.id);
  if (p.issues) throw resp.status(400, p.issues[0].message);
  const id = p.output;

  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) throw to_auth(url);

  if (session.user.role !== "admin") {
    const label = await opened_site_label(db, id);
    if (label) throw redirect(`https://${site_host(label)}`);
    if (!(await user_reaches_npo(db, session.user.id, id))) {
      const reg_id = await held_application(db, id, session.user.email);
      if (reg_id) throw redirect(`/register/${reg_id}/${steps.summary}`);
      throw resp.status(403);
    }
  }

  context.set(user_ctx, session.user);
  context.set(admin_ctx, id);
  return next();
};
