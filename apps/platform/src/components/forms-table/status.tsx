import { Portal } from "@ark-ui/react/portal";
import { createListCollection, Select } from "@ark-ui/react/select";
import { popup_anim } from "@better-giving/ui";
import { ChevronDownIcon } from "lucide-react";
import { use_live_params } from "#/hooks/use-live-params";

type FormStatusFilter = "all" | "active" | "inactive";
const OPTS: FormStatusFilter[] = ["all", "active", "inactive"];
const LABEL: Record<FormStatusFilter, string> = {
  all: "All",
  active: "Active",
  inactive: "Inactive",
};
const COLLECTION = createListCollection({
  items: OPTS,
  itemToString: (v) => LABEL[v],
});

/** the Status column's header: the filter lives in the table card's header
 *  strip, so an empty result still shows the control that emptied it. */
export function StatusFilter() {
  const [params, set_params] = use_live_params();
  const raw = params.get("status");
  const value: FormStatusFilter =
    raw === "active" || raw === "inactive" ? raw : "all";
  return (
    <Select.Root
      collection={COLLECTION}
      value={[value]}
      onValueChange={(e) => {
        const v = e.value[0];
        if (!v) return;
        set_params((p) => {
          p.set("status", v);
          p.delete("next");
          return p;
        });
      }}
      positioning={{ placement: "bottom-start", gutter: 4 }}
      className="inline-flex items-center gap-1"
    >
      <Select.Label>Status</Select.Label>
      <Select.Trigger className="inline-flex items-center gap-1 font-normal text-gray-11 cursor-pointer">
        <Select.ValueText />
        <ChevronDownIcon className="icon-sm" />
      </Select.Trigger>
      <Portal>
        <Select.Positioner>
          <Select.Content
            className={`bg-popover rounded-card shadow-floating text-gray-12 min-w-28 overflow-hidden z-floating ${popup_anim}`}
          >
            {OPTS.map((v) => (
              <Select.Item key={v} item={v} className="selector-opt text-sm">
                <Select.ItemText>{LABEL[v]}</Select.ItemText>
              </Select.Item>
            ))}
          </Select.Content>
        </Select.Positioner>
      </Portal>
    </Select.Root>
  );
}

export function StatusBadge({ status }: { status: string | null }) {
  const is_active = status === "active";
  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium ${
        is_active
          ? "bg-success-subtle text-success-subtle-fg"
          : "bg-gray-3 text-gray-11"
      }`}
    >
      <span
        className={`size-1.5 rounded-full ${is_active ? "bg-success" : "bg-gray-11"}`}
      />
      {is_active ? "Active" : "Inactive"}
    </span>
  );
}
