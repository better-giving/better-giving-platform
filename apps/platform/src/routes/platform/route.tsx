import { href } from "react-router";
import { admin_mdlwr, auth_mdlwr } from "#/.server/auth";
import { DashboardFrame } from "#/components/dashboard-frame";
import { metas } from "#/helpers/seo";
import type { Route } from "./+types/route";
import { link_groups } from "./constants";

export { ErrorBoundary } from "#/components/error";

export const meta: Route.MetaFunction = () =>
  metas({ title: "Platform admin" });

export const middleware = [auth_mdlwr, admin_mdlwr];

export default function Page() {
  return (
    <DashboardFrame
      rootRoute={`${href("/platform")}/`}
      linkGroups={link_groups}
      account={{ name: "Account", org: "Platform admin" }}
    />
  );
}
