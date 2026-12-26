import { admin_ctx, user_ctx } from "#/.server/auth";
import { dataWithSuccess } from "#/.server/toast";
import type { AuthUser } from "#/types/auth";
import type { INpoAdmin } from "@/users";
import { site_host } from "$/hosting/label";
import { db } from "$/pg/db";
import { opened_site_label } from "$/pg/queries/npo-access";
import { npo_admins, npo_invite_del, userxnpo_del } from "$/pg/queries/user";
import type { Route } from "./+types/route";

export interface LoaderData {
  user: AuthUser;
  admins: INpoAdmin[];
  /** the nonprofit's hosted site, once open: its people are managed there. the
   * member list it sends, once stored, alone decides who has access */
  site_host: string | null;
}

export const members = async (x: Route.LoaderArgs) => {
  const id = x.context.get(admin_ctx);
  const user = x.context.get(user_ctx);
  const [admins, label] = await Promise.all([
    npo_admins(id),
    opened_site_label(db, id),
  ]);
  return {
    admins,
    user,
    site_host: label && site_host(label),
  } satisfies LoaderData;
};

export const delete_action = async (x: Route.ActionArgs) => {
  const id = x.context.get(admin_ctx);
  const body = (await x.request.json()) as {
    to_remove?: string;
    pending_email?: string;
  };
  if (body.pending_email) {
    await npo_invite_del(id, body.pending_email);
  } else if (body.to_remove) {
    await userxnpo_del(id, body.to_remove, x.context.get(user_ctx).id);
  } else {
    throw new Response("Bad request", { status: 400 });
  }

  return dataWithSuccess(null, "Member removed");
};
