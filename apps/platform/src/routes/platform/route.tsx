import { href } from "react-router";
import { admin_mdlwr, auth_mdlwr, user_ctx } from "#/.server/auth";
import { DashboardFrame, rail_from } from "#/components/dashboard-frame";
import { metas } from "#/helpers/seo";
import type { Route } from "./+types/route";
import { link_groups } from "./constants";

export { ErrorBoundary } from "#/components/error";

export const meta: Route.MetaFunction = () =>
  metas({ title: "Platform admin" });

export const middleware = [auth_mdlwr, admin_mdlwr];

export const loader = async ({ context, request }: Route.LoaderArgs) => {
  const { name, email } = context.get(user_ctx);
  return { name, email, rail: rail_from(request) };
};

export default function Page({ loaderData: data }: Route.ComponentProps) {
  return (
    <DashboardFrame
      rootRoute={`${href("/platform")}/`}
      linkGroups={link_groups}
      account={{ name: data.name, email: data.email, org: "Platform admin" }}
      rail={data.rail}
    />
  );
}
