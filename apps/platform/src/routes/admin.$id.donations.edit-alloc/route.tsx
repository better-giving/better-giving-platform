import { Switch } from "@better-giving/ui";
import { useState } from "react";
import type { MetaFunction } from "react-router";
import { useFetcher } from "react-router";
import { RouteModal } from "#/components/route-modal";
import { use_admin_data } from "#/pages/admin/use-admin-data";
import { admin_page_meta } from "#/routes/admin.$id/page-meta";
import type { EndowmentUpdate } from "#/services/types";
import { default_allocation } from "@/constants/common";
import type { IAllocation } from "@/donations";
import { alloc_opts, to_alloc_opt_value } from "./common";
import { AllocationOptions } from "./options";
import { AllocationSlider } from "./slider";

export { ErrorModal as ErrorBoundary } from "#/components/error";

// the layout's middleware runs on a client navigation only if a loader is requested
export const loader = () => null;

// keyed, so the modal shell reads the submission Content makes
const fetcher_key = "edit-alloc";

export const meta: MetaFunction = ({ matches }) =>
  admin_page_meta("Choose allocation", matches);

// "nearest" leaves a preset already in view where it is. on a custom split none
// is ticked, so the modal stays at its top
const show_ticked = (presets: HTMLDivElement | null) => {
  presets
    ?.querySelector("[data-state=checked]")
    ?.scrollIntoView({ block: "nearest" });
};

export default function AllocationEdit() {
  const data = use_admin_data();
  const fetcher = useFetcher({ key: fetcher_key });
  return (
    <RouteModal
      busy={fetcher.state !== "idle"}
      classes="grid gap-y-4 bg-popover p-6 scroll-p-6"
    >
      <Content {...(data?.endow.allocation ?? default_allocation)} />
    </RouteModal>
  );
}

function Content(props: IAllocation) {
  const fetcher = useFetcher({ key: fetcher_key });
  const [alloc, set_alloc] = useState<IAllocation>(props);
  const [is_custom, set_is_custom] = useState(
    alloc_opts.every((opt) => opt.value !== to_alloc_opt_value(props))
  );

  const is_loading = fetcher.state !== "idle";

  return (
    <>
      <h4>Choose allocation</h4>

      <Switch
        checked={is_custom}
        onChange={(e) => set_is_custom(e.target.checked)}
      >
        Set custom allocation
      </Switch>
      {is_custom && (
        <AllocationSlider
          disabled={is_loading}
          value={alloc}
          onChange={(v) => set_alloc(v)}
        />
      )}

      <div ref={show_ticked} className="mt-4">
        <AllocationOptions value={alloc} onChange={set_alloc} />
      </div>

      <button
        disabled={is_loading}
        type="button"
        className="btn btn-primary mt-4"
        onClick={async () => {
          const update: EndowmentUpdate = { allocation: alloc };
          fetcher.submit(update, {
            method: "PATCH",
            action: "..",
            encType: "application/json",
          });
        }}
      >
        {is_loading ? "Updating.." : "Save"}
      </button>
    </>
  );
}
