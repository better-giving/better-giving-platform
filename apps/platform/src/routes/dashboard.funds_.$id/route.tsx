import { show_toast } from "@better-giving/ui";
import { useEffect } from "react";
import { useFetcher } from "react-router";
import { richtext_styles } from "#/components/rich-text";
import { keep_form } from "#/components/supporter-campaign/form";
import type { IRefusal } from "#/components/supporter-campaign/schema";
import { metas } from "#/helpers/seo";
import { GENERIC_ERROR_MESSAGE } from "@/constants/common";
import type { Route } from "./+types/route";
import { CampaignStatus, type TIntent } from "./page";

export { ErrorBoundary } from "#/components/error";
export { action, loader } from "./api";
export const links: Route.LinksFunction = () => [...richtext_styles];
export const meta: Route.MetaFunction = ({ loaderData }) =>
  metas({ title: loaderData?.name ?? "My campaigns" });

export const clientAction = ({ serverAction }: Route.ClientActionArgs) =>
  keep_form(serverAction);

export default function Page({ loaderData }: Route.ComponentProps) {
  const fetcher = useFetcher<IRefusal | null>();

  const answer = fetcher.data;
  useEffect(() => {
    if (answer?.failed) {
      show_toast({ type: "error", message: GENERIC_ERROR_MESSAGE });
    }
  }, [answer]);

  return (
    <div className="px-4 py-4 md:px-10 md:py-8">
      <CampaignStatus
        {...loaderData}
        pending={
          fetcher.state === "idle"
            ? null
            : (fetcher.formData?.get("intent") as TIntent | null)
        }
        on_action={(intent) => fetcher.submit({ intent }, { method: "POST" })}
      />
    </div>
  );
}
