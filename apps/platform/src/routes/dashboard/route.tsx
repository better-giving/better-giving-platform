import { href } from "react-router";
import { auth_mdlwr, user_ctx } from "#/.server/auth";
import { DashboardFrame, rail_from } from "#/components/dashboard-frame";
import { metas } from "#/helpers/seo";
import type { Route } from "./+types/route";
import { linkGroups } from "./routes";

export { ErrorBoundary } from "#/components/error";

export const meta: Route.MetaFunction = () => metas({ title: "My donations" });

export const middleware = [auth_mdlwr];

export const loader = async ({ context, request }: Route.LoaderArgs) => {
  return { user: context.get(user_ctx), rail: rail_from(request) };
};

export default function Layout({ loaderData: data }: Route.ComponentProps) {
  return (
    <DashboardFrame
      rootRoute={`${href("/dashboard")}/`}
      linkGroups={linkGroups}
      account={{ name: data.user.name, email: data.user.email }}
      rail={data.rail}
    />
  );
}
