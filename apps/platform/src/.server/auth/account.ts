import { display_name } from "@/users/display-name";
import type { DbOrTx } from "$/pg/queries/helpers";
import { user_get } from "$/pg/queries/user";
import type { AuthUser } from "./middleware";

/** who the dashboard's account row and menu name. read from the user row, not
 *  the session: the session user rides a cookie cache, so a profile rename
 *  would keep the old name there until it lapsed. an account with no name at
 *  all is labelled by its address */
export async function account_of(user: AuthUser, tx?: DbOrTx) {
  const row = await user_get(user.email, tx);
  return {
    name: display_name(
      row?.first_name,
      row?.last_name,
      user.name || user.email
    ),
    email: user.email,
  };
}
