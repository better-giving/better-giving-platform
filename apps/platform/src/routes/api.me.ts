import type { LoaderFunctionArgs } from "react-router";
import { get_session } from "#/.server/auth";
import { user_npos } from "#/.server/user";
import type { PublicUser } from "#/types/auth";
import { user_get } from "$/pg/queries/user";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { user } = await get_session(request);

  if (!user) {
    return Response.json(null, {
      headers: { "cache-control": "private, no-store" },
    });
  }

  const [orgs, db_user] = await Promise.all([
    user_npos(user.id),
    user_get(user.email),
  ]);

  const public_user: PublicUser = {
    avatar_url: db_user?.avatar_url ?? undefined,
    is_admin: user.role === "admin",
    orgs,
  };

  return Response.json(
    // empty bookmarks list kept for older browser tabs expecting an array
    { ...public_user, bookmarks: [] },
    {
      headers: { "cache-control": "private, no-store" },
    }
  );
};
