import { href, useSearchParams } from "react-router";
import { CacheRoute, createClientLoaderCache } from "remix-client-cache";
import { NestedHeader } from "#/components/nested-header";
import { metas } from "#/helpers/seo";
import { use_table } from "#/hooks/use-table";
import { InterestHistoryTable } from "#/pages/platform-admin/savings/history-table-interest";
import type { Route } from "./+types/route";

export { loader } from "./api";
export const clientLoader = createClientLoaderCache<Route.ClientLoaderArgs>();
export const meta: Route.MetaFunction = () =>
  metas({ title: "Savings - Interest history" });

export default CacheRoute(Page);
function Page({ loaderData: page1 }: Route.ComponentProps) {
  const [search] = useSearchParams();
  const { node } = use_table({
    table: (x) => <InterestHistoryTable {...x} />,
    page1,
    classes: "mt-4",
    gen_loader: (load, next) => () => {
      const p = new URLSearchParams(search);
      if (next) p.set("next", next);
      load(`?${p.toString()}`);
    },
  });

  return (
    <div className="px-4 py-4 md:px-10 md:py-8">
      <NestedHeader
        parents={[{ label: "Savings", to: href("/platform/savings") }]}
        title="Interest history"
        classes="mb-4"
      />
      {node}
    </div>
  );
}
