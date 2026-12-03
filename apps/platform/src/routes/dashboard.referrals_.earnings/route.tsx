import { href, useSearchParams } from "react-router";
import { CacheRoute, createClientLoaderCache } from "remix-client-cache";
import { NestedHeader } from "#/components/nested-header";
import { use_table } from "#/hooks/use-table";
import { EarningsHistory } from "#/pages/user-dashboard/referrals/earnings-table";
import type { Route } from "./+types/route";

export { loader } from "./api";
export const clientLoader = createClientLoaderCache<Route.ClientLoaderArgs>();

export default CacheRoute(Page);
function Page({ loaderData: page1 }: Route.ComponentProps) {
  const [params] = useSearchParams();
  const { node } = use_table({
    page1,
    table: (props) => <EarningsHistory {...props} />,
    classes: "mt-2",
    gen_loader: (load, next) => () => {
      const p = new URLSearchParams(params);
      if (next) p.set("next", next);
      load(`?${p.toString()}`);
    },
  });

  return (
    <div className="px-4 py-4 md:px-10 md:py-8">
      <NestedHeader
        parents={[{ label: "My referrals", to: href("/dashboard/referrals") }]}
        title="Earnings"
        classes="mb-2"
      />
      {node}
    </div>
  );
}
