import {
  createContext,
  href,
  type MiddlewareFunction,
  redirect,
} from "react-router";
import { safeParse } from "valibot";
import { resp } from "@/helpers/https";
import { $int_gte1 } from "@/npo/schema";
import {
  is_bank_code_page,
  is_banking_page,
  is_form,
  is_site_page,
  landing_of,
  site_user_id,
} from "@/site-pages";
import { db } from "$/pg/db";
import { is_list_governed, user_reaches_npo } from "$/pg/queries/npo-access";
import type { IClaim } from "$/site-auth/bank-code";
import type { ISiteSession } from "$/site-auth/session";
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

/** the person signed in through a hosted site, when that is how they came in */
export const site_ctx = createContext<ISiteSession | null>(null);

/** a stand-in user for a site session: no Better Giving account, so no id of
 * its own and no donor data behind it. pages that read `user_ctx` get the
 * email and a name; nothing that reads a user's own records finds any */
const site_user = (s: ISiteSession): AuthUser =>
  ({
    id: site_user_id(s),
    email: s.email,
    emailVerified: true,
    name: s.email,
    first_name: "",
    last_name: "",
    role: "user",
    image: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  }) as unknown as AuthUser;

/** the one check of the `admin.$id` layout. a Better Giving account or a
 * session through the nonprofit's site gets in by its own rule; and a hosted
 * nonprofit's admin is only its allow-listed pages (`@/site-pages`): any other
 * admin URL, Members included, goes to the landing. a site session reaches
 * only its own nonprofit and never anything outside the list */
export const admin_layout_mdlwr: MiddlewareFunction = async (args, next) => {
  const { request, context, params, url } = args;
  const p = safeParse($int_gte1, params.id);
  if (p.issues) throw resp.status(400, p.issues[0].message);
  const id = p.output;

  const session = await auth.api.getSession({ headers: request.headers });
  const staff = session?.user.role === "admin";
  // an account that reaches this nonprofit goes in as itself. one that does
  // not (a donor's account, signed in beside a site session) falls through to
  // the site session instead of shutting it out
  if (session && (staff || (await user_reaches_npo(db, session.user.id, id)))) {
    context.set(user_ctx, session.user);
    context.set(admin_ctx, id);
    if (
      !staff &&
      !is_site_page(id, url.pathname) &&
      (await is_list_governed(db, id))
    ) {
      throw redirect(landing_of(id));
    }
    return next();
  }

  // the site-session code uses node:crypto: loaded only off the account path
  // (no account, or one that can't reach this nonprofit), so a browser-mode
  // test that builds its auth mock from this module never pulls it in
  const { read_site_session } = await import("$/site-auth/session");
  const site = await read_site_session(db, request);
  if (!site) {
    if (session) throw resp.status(403);
    throw to_auth(url);
  }
  if (site.npo_id !== id) throw resp.status(403);
  if (!is_site_page(id, url.pathname)) throw redirect(landing_of(id));
  // a change to the nonprofit's bank details needs the emailed code, checked
  // here for every banking post so no page has to remember to. the one form
  // post that is let through unspent is the code step's own, on its own page.
  // the post that files a new account is let through on a verified code and
  // leaves it unspent: its action spends the code with the save, so a post
  // refused on the way (a taken recipient, the cap) costs the member nothing.
  // a bank account's own Set Default or Delete claims the code here, so two
  // posts cannot both use it, and gives it back when the post changed nothing;
  // with no code verified, the person goes through the code step and is sent
  // back to finish it. any other banking post spends it here
  const changes = request.method !== "GET" && request.method !== "HEAD";
  let claimed: IClaim | null = null;
  if (changes && is_banking_page(id, url.pathname)) {
    const on_code_page = is_bank_code_page(id, url.pathname);
    const code_step = on_code_page && is_form(request);
    if (!code_step) {
      const m = await import("$/site-auth/bank-code");
      const post = on_code_page ? null : m.bank_post_of(id, url.pathname);
      if (on_code_page) {
        if (!(await m.is_unlocked(db, site.id))) {
          throw resp.status(403, "Enter the code we emailed you first");
        }
      } else if (post) {
        claimed = await m.consume_unlock(db, site.id);
        if (!claimed) {
          const finish = m.sign_finish(site.id, `${post.kind}:${post.bank_id}`);
          throw redirect(
            `${href("/admin/:id/banking/new", { id: String(id) })}?finish=${encodeURIComponent(finish)}`
          );
        }
      } else if (!(await m.consume_unlock(db, site.id))) {
        throw resp.status(403, "Enter the code we emailed you first");
      }
    }
  }
  context.set(site_ctx, site);
  context.set(user_ctx, site_user(site));
  context.set(admin_ctx, id);
  if (!claimed) return next();

  const [{ release_unlock }, { track_bank_write }] = await Promise.all([
    import("$/site-auth/bank-code"),
    import("$/pg/queries/banking"),
  ]);
  const wrote = { landed: false };
  let res: Awaited<ReturnType<typeof next>> | undefined;
  let failure: { err: unknown } | undefined;
  try {
    res = await track_bank_write(wrote, next);
  } catch (err) {
    failure = { err };
  }
  // the action records the moment its write lands, so what the code pays for
  // is that and nothing read back afterwards: a write that landed keeps the
  // code spent even if a later step (the notice to the team) failed or another
  // request has since changed the account, and a post that wrote nothing gives
  // back the one code it claimed
  if (!wrote.landed) await release_unlock(db, claimed);
  if (failure) throw failure.err;
  return res as Awaited<ReturnType<typeof next>>;
};
