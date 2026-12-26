import { useEffect, useRef } from "react";
import { richtext_styles } from "#/components/rich-text";
import { metas } from "#/helpers/seo";
import { use_hydrated } from "#/hooks/use-hydrated";
import { focus_without_ring } from "#/hooks/use-route-focus";
import type { Route } from "./+types/route";
import { Chooser } from "./chooser";
import { keep_form, SupporterForm } from "./form";

export { ErrorBoundary } from "#/components/error";
export { action, loader } from "./api";
export const links: Route.LinksFunction = () => [...richtext_styles];

export const meta: Route.MetaFunction = ({ loaderData }) =>
  metas({
    title:
      loaderData?.view === "form" ? "Start a campaign" : "Choose a nonprofit",
  });

export const clientAction = ({ serverAction }: Route.ClientActionArgs) =>
  keep_form(serverAction);

export default function Page({ loaderData }: Route.ComponentProps) {
  if (loaderData.view === "choose") {
    const { view, ...choices } = loaderData;
    return <Chooser {...choices} />;
  }
  return <Start npo={loaderData.npo} origin={loaderData.origin} />;
}

function Start(
  props: Pick<Parameters<typeof SupporterForm>[0], "npo" | "origin">
) {
  const heading = useRef<HTMLHeadingElement>(null);
  // the chooser is at the same path, which the app's own move of focus to a new
  // page's heading goes by
  const loaded_here = use_hydrated();
  const came_from_app = useRef(loaded_here);
  useEffect(() => {
    if (!came_from_app.current || !heading.current) return;
    focus_without_ring(heading.current, { preventScroll: true });
  }, []);

  return (
    <main className="page py-6 md:py-12">
      <div className="mx-auto max-w-4xl">
        <h1 ref={heading} className="mb-6 text-2xl font-bold md:text-3xl">
          Start a campaign
        </h1>
        <SupporterForm {...props} />
      </div>
    </main>
  );
}
