import {
  account_of,
  admin_ctx,
  admin_layout_mdlwr,
  site_ctx,
  user_ctx,
} from "#/.server/auth";
import { DashboardFrame, rail_from } from "#/components/dashboard-frame";
import { db } from "$/pg/db";
import { npo_get } from "$/pg/queries/npo";
import { is_list_governed } from "$/pg/queries/npo-access";
import type { Route } from "./+types/route";
import { linkGroups, site_link_groups } from "./constants";
import { OrgSwitcher } from "./org-switcher";
import { admin_title } from "./page-meta";
import type { LoaderData } from "./types";

export { ErrorBoundary } from "#/components/error";

export const meta: Route.MetaFunction = ({ loaderData: d }) =>
  admin_title("Dashboard", d?.endow.name);

export const middleware = [admin_layout_mdlwr];

export const loader = async ({ context, request }: Route.LoaderArgs) => {
  const user = context.get(user_ctx);
  const id = context.get(admin_ctx);
  const site = context.get(site_ctx);

  const npo = await npo_get(id);
  if (!npo) throw new Response("Not found", { status: 404 });

  return {
    user,
    account: await account_of(user),
    id,
    rail: rail_from(request),
    // the layout sends an account's other urls to the landing when the site's
    // stored list governs the nonprofit (whatever state the site is in), staff
    // aside, so the menu shows the same pages and no more, by the same test
    site_menu:
      !!site || (user.role !== "admin" && (await is_list_governed(db, id))),
    site_session: !!site,
    endow: {
      logo: npo.logo,
      name: npo.name,
      allocation: npo.allocation,
      payout_minimum: npo.payout_minimum,
    },
  } satisfies LoaderData;
};

export default function AdminLayout({
  loaderData: data,
}: Route.ComponentProps) {
  return (
    <DashboardFrame
      rootRoute="/admin/:id/"
      linkGroups={data.site_menu ? site_link_groups : linkGroups}
      site_session={data.site_session}
      rail={data.rail}
      account={{ ...data.account, org: data.endow.name }}
      brand={<OrgSwitcher {...data.endow} />}
    />
  );
}
