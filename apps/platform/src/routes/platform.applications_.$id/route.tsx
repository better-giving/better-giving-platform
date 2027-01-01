import { useLocation } from "react-router";
import { NestedHeader } from "#/components/nested-header";
import { metas } from "#/helpers/seo";
import { list_url } from "#/routes/platform.applications/list-url";
import type { Route } from "./+types/route";
import Loaded from "./loaded";

export const meta: Route.MetaFunction = ({ loaderData: d }) => {
  if (!d?.reg) return [];
  return metas({
    title: d.reg.o_name
      ? `Application review - ${d.reg.o_name}`
      : "Application review",
  });
};

export const headers: Route.HeadersFunction = () => ({
  "Cache-Control": "private, no-store",
});

export { action, loader } from "./api";
export { ErrorBoundary } from "#/components/error";

export default function Page({ loaderData }: Route.ComponentProps) {
  const { reg, wacc, wacc_unavailable, wire, approvable } = loaderData;
  const { search } = useLocation();

  return (
    <div className="grid content-start gap-y-4 gap-x-3 px-4 py-4 md:px-10 md:py-8 w-full">
      <NestedHeader
        parents={[{ label: "NPO applications", to: list_url(search) }]}
        title={reg.o_name || "Application review"}
      />
      <Loaded
        {...reg}
        bank={wacc}
        bank_unavailable={wacc_unavailable}
        wire={wire}
        approvable={approvable}
      />
    </div>
  );
}
