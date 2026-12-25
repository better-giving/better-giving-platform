import {
  account_of,
  admin_ctx,
  auth_mdlwr,
  npo_admin_mdlwr,
  user_ctx,
} from "#/.server/auth";
import { DashboardFrame, rail_from } from "#/components/dashboard-frame";
import { routes } from "#/pages/admin/routes";
import { npo_get } from "$/pg/queries/npo";
import { sc_waiting_count } from "$/pg/queries/supporter-campaign";
import type { Route } from "./+types/route";
import { linkGroups } from "./constants";
import { OrgSwitcher } from "./org-switcher";
import { admin_title } from "./page-meta";
import type { LoaderData } from "./types";

export { ErrorBoundary } from "#/components/error";

export const meta: Route.MetaFunction = ({ loaderData: d }) =>
  admin_title("Dashboard", d?.endow.name);

export const middleware = [auth_mdlwr, npo_admin_mdlwr];

export const loader = async ({ context, request }: Route.LoaderArgs) => {
  const user = context.get(user_ctx);
  const id = context.get(admin_ctx);

  const npo = await npo_get(id);
  if (!npo) throw new Response("Not found", { status: 404 });

  return {
    user,
    account: await account_of(user),
    id,
    rail: rail_from(request),
    waiting: await sc_waiting_count(id),
    endow: {
      logo: npo.logo,
      name: npo.name,
      allocation: npo.allocation,
      payout_minimum: npo.payout_minimum,
    },
  } satisfies LoaderData & { waiting: number };
};

export default function AdminLayout({
  loaderData: data,
}: Route.ComponentProps) {
  const { campaigns } = routes;
  const { waiting } = data;
  return (
    <DashboardFrame
      rootRoute="/admin/:id/"
      linkGroups={linkGroups}
      counts={
        waiting > 0
          ? {
              [campaigns]: {
                count: waiting,
                to: `${campaigns}?tab=supporters`,
              },
            }
          : undefined
      }
      rail={data.rail}
      account={{ ...data.account, org: data.endow.name }}
      brand={<OrgSwitcher {...data.endow} />}
    />
  );
}
