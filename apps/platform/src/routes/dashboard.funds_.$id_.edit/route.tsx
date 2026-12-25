import { richtext_styles } from "#/components/rich-text";
import { metas } from "#/helpers/seo";
import { keep_form, SupporterForm } from "#/routes/_app.campaigns.new/form";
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
    <div className="w-full max-w-4xl px-4 py-4 md:px-10 md:py-8">
      <h1 className="sr-only">Edit campaign</h1>
      <SupporterForm
        key={stored.id}
        npo={npo}
        origin={origin}
        stored={stored}
      />
    </div>
  );
}
