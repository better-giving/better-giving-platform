import {
  admin_ctx,
  auth_mdlwr,
  npo_admin_mdlwr,
  user_ctx,
} from "#/.server/auth";
import { DashboardFrame, rail_from } from "#/components/dashboard-frame";
import { npo_get } from "$/pg/queries/npo";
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
    id,
    rail: rail_from(request),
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
      linkGroups={linkGroups}
      rail={data.rail}
      account={{
        name: data.user.name,
        email: data.user.email,
        org: data.endow.name,
      }}
      brand={<OrgSwitcher {...data.endow} />}
    />
  );
}
