import { href } from "react-router";
import { account_of, admin_mdlwr, auth_mdlwr, user_ctx } from "#/.server/auth";
import { DashboardFrame, rail_from } from "#/components/dashboard-frame";
import { metas } from "#/helpers/seo";
import type { Route } from "./+types/route";
import { link_groups } from "./constants";

export { ErrorBoundary } from "#/components/error";

export const meta: Route.MetaFunction = () =>
  metas({ title: "Platform admin" });

export const middleware = [auth_mdlwr, admin_mdlwr];

export const loader = async ({ context, request }: Route.LoaderArgs) => {
  const user = context.get(user_ctx);
  return {
    name: user.name,
    email: user.email,
    account: await account_of(user),
    rail: rail_from(request),
  };
};

export default function Page({ loaderData: data }: Route.ComponentProps) {
  return (
    <DashboardFrame
      rootRoute={`${href("/platform")}/`}
      linkGroups={link_groups}
      account={{ ...data.account, org: "Platform admin" }}
      rail={data.rail}
    />
  );
}
