import type { AuthUser } from "#/types/auth";
import type { INpo } from "$/pg/queries/npo";

export interface LoaderData {
  id: number;
  user: AuthUser;
  rail: boolean;
  /** a hosted nonprofit: the menu is its allow-listed pages only */
  site_menu?: boolean;
  /** where the hosted nonprofit's own site is; null when it has no site to open */
  site_url: string | null;
  /** signed in through the site: no donor pages in the account menu */
  site_session: boolean;
  account: { name: string; email: string };
  endow: Pick<INpo, "logo" | "name" | "allocation" | "payout_minimum">;
}
