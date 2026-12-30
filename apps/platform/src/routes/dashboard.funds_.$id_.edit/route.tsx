import { href } from "react-router";
import { NestedHeader } from "#/components/nested-header";
import { richtext_styles } from "#/components/rich-text";
import { keep_form, SupporterForm } from "#/components/supporter-campaign/form";
import { metas } from "#/helpers/seo";
import type { Route } from "./+types/route";

export { ErrorBoundary } from "#/components/error";
export { action, loader } from "./api";
export const links: Route.LinksFunction = () => [...richtext_styles];
export const meta: Route.MetaFunction = () => metas({ title: "Edit campaign" });

export const clientAction = ({ serverAction }: Route.ClientActionArgs) =>
  keep_form(serverAction);

export default function Page({ loaderData }: Route.ComponentProps) {
  const { npo, origin, ...stored } = loaderData;
  return (
    <div className="grid w-full min-w-0 max-w-4xl gap-6 px-4 py-4 md:px-10 md:py-8">
      <NestedHeader
        parents={[{ label: "My campaigns", to: href("/dashboard/funds") }]}
        title="Edit campaign"
      />
      <SupporterForm
        key={stored.id}
        npo={npo}
        origin={origin}
        stored={stored}
      />
    </div>
  );
}
