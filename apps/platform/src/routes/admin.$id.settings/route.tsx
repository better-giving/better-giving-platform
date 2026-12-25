import { Tab, TabList, TabPanel, Tabs } from "@better-giving/ui";
import { Outlet, useSearchParams } from "react-router";
import { CacheRoute, createClientLoaderCache } from "remix-client-cache";
import { admin_page_meta } from "#/routes/admin.$id/page-meta";
import type { DonateMethodId } from "@/schemas";
import type { Route } from "./+types/route";
import { CampaignTab } from "./campaign";
import { DonationTab } from "./donation";
import { DonationFormTab } from "./donation-form";

export { action, loader } from "./api";
export const clientLoader = createClientLoaderCache<Route.ClientLoaderArgs>();
export { ErrorBoundary } from "#/components/error";

export const meta: Route.MetaFunction = ({ matches }) =>
  admin_page_meta("Settings", matches);

export default CacheRoute(Page);

const TABS = [
  { id: "donation", name: "Donation" },
  { id: "campaigns", name: "Supporter campaigns" },
  { id: "donation-form", name: "Donation form" },
] as const;

type TabId = (typeof TABS)[number]["id"];

/** a missing or unknown `tab` is Donation; `fundraisers`/`campaign` are previous values of this tab */
function shown_tab(raw: string | null): TabId {
  if (raw === "campaigns" || raw === "fundraisers" || raw === "campaign")
    return "campaigns";
  if (raw === "donation-form") return "donation-form";
  return "donation";
}

function Page({ loaderData: endow }: Route.ComponentProps) {
  const [params, set_params] = useSearchParams();
  const tab = shown_tab(params.get("tab"));
  return (
    <div className="w-full max-w-[1400px] px-4 py-4 md:px-10 md:py-8">
      <h1 className="sr-only">Settings</h1>
      <Tabs
        value={tab}
        onValueChange={({ value }) => {
          const next = new URLSearchParams(params);
          next.set("tab", value);
          set_params(next, { preventScrollReset: true });
        }}
      >
        <TabList aria-label="Settings" scroll>
          {TABS.map((item) => (
            <Tab key={item.id} value={item.id} classes="max-sm:px-1">
              {item.name}
            </Tab>
          ))}
        </TabList>
        <div className="card mt-4 md:mt-8">
          <TabPanel value="donation">
            <DonationTab
              receipt_msg={endow.receipt_msg ?? ""}
              donor_address_required={endow.donor_address_required ?? false}
              hide_bg_tip={endow.hide_bg_tip ?? false}
            />
          </TabPanel>
          <TabPanel value="campaigns">
            <CampaignTab fund_opt_in={endow.fund_opt_in ?? false} />
          </TabPanel>

          <TabPanel value="donation-form">
            <DonationFormTab
              donate_methods={
                endow.donate_methods ?? (["stripe"] as DonateMethodId[])
              }
              increments={endow.increments ?? []}
              freqs={endow.donate_frequencies ?? undefined}
            />
          </TabPanel>
        </div>
      </Tabs>
      <Outlet />
    </div>
  );
}
