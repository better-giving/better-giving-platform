import { metas } from "#/helpers/seo";
import type { Route } from "./+types/route";
import { MyCampaigns } from "./page";

export { ErrorBoundary } from "#/components/error";
export { user_funds as loader } from "./api";
export const meta: Route.MetaFunction = () => metas({ title: "My campaigns" });

export default function Page({ loaderData }: Route.ComponentProps) {
  return (
    <div className="px-4 py-4 md:px-10 md:py-8">
      <MyCampaigns {...loaderData} />
    </div>
  );
}
