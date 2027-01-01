import { Popover } from "@ark-ui/react/popover";
import { Portal } from "@ark-ui/react/portal";
import { DrawerIcon } from "@better-giving/ui";
import { FilterIcon } from "lucide-react";
import { useState } from "react";
import { parse } from "valibot";
import { use_live_params } from "#/hooks/use-live-params";
import { search } from "@/helpers/https";
import { regs_search } from "@/reg/schema";
import { Form } from "./form";
import type { FV } from "./schema";

type Props = {
  classes?: string;
  isDisabled: boolean;
};

export function Filter({ classes = "", isDisabled }: Props) {
  const [params, set_params] = use_live_params();
  const [open, set_open] = useState(false);
  const parsed = parse(regs_search, search(params));

  async function onSubmit(fv: FV) {
    // search query and sort carry over
    set_params((p) => {
      for (const k of [
        "status",
        "country",
        "start_date",
        "end_date",
      ] as const) {
        const val = fv[k];
        // always set status so "" (all) reaches the loader
        if (val || k === "status") p.set(k, val ?? "");
        else p.delete(k);
      }
      return p;
    });
    set_open(false);
  }

  // clears the filters and the search; the sort stays, as Apply keeps it
  function onReset() {
    set_params((p) => {
      const sort = new URLSearchParams();
      for (const k of ["sort_key", "sort_dir"]) {
        const v = p.get(k);
        if (v) sort.set(k, v);
      }
      return sort;
    });
    set_open(false);
  }

  return (
    <div className={`${classes} flex relative items-center`}>
      <Popover.Root
        open={open}
        onOpenChange={(e) => set_open(e.open)}
        positioning={{ placement: "bottom", gutter: 4 }}
      >
        <Popover.Trigger
          disabled={isDisabled}
          className="w-full flex justify-center items-center p-3 rounded bg-primary text-primary-fg hover:bg-primary-hover lg:text-gray-11 lg:bg-surface lg:border lg:border-input lg:hover:bg-gray-4 lg:hover:border-input-hover lg:w-[22.3rem] lg:justify-between disabled:bg-gray-3 disabled:text-gray-11 lg:disabled:bg-gray-3 focus-visible:outline-2 focus-visible:outline-ring"
        >
          <FilterIcon className="mr-1 lg:hidden icon-md" />
          <div className="font-semibold text-sm">Filter</div>
          <DrawerIcon is_open={open} className="hidden lg:inline icon-xl" />
        </Popover.Trigger>

        <Portal>
          <Popover.Positioner className="z-floating">
            <Form params={parsed} onSubmit={onSubmit} onReset={onReset} />
          </Popover.Positioner>
        </Portal>
      </Popover.Root>
    </div>
  );
}
