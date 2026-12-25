import { popup_anim, popup_text } from "@better-giving/ui";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemText,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/react/select";
import { ChevronDownIcon } from "lucide-react";
import { use_live_params } from "#/hooks/use-live-params";

type FormStatusFilter = "all" | "active" | "inactive";
const OPTS: FormStatusFilter[] = ["all", "active", "inactive"];
const LABEL: Record<FormStatusFilter, string> = {
  all: "All",
  active: "Active",
  inactive: "Inactive",
};
const ITEMS = OPTS.map((v) => ({ value: v, label: LABEL[v] }));

/** the Status column's header: the filter lives in the table card's header
 *  strip, so an empty result still shows the control that emptied it. */
export function StatusFilter() {
  const [params, set_params] = use_live_params();
  const raw = params.get("status");
  const value: FormStatusFilter =
    raw === "active" || raw === "inactive" ? raw : "all";
  return (
    <Select<FormStatusFilter>
      items={ITEMS}
      value={value}
      onValueChange={(next, d) => {
        if (!next) return d.cancel();
        set_params((p) => {
          p.set("status", next);
          p.delete("next");
          return p;
        });
      }}
      // the ends stop, and a press outside reaches what it lands on
      loop={false}
      modal={false}
    >
      <div className="inline-flex items-center gap-1">
        <SelectLabel render={<span />}>Status</SelectLabel>
        <SelectTrigger className="inline-flex items-center gap-1 font-normal text-gray-11 cursor-pointer">
          <SelectValue />
          <ChevronDownIcon className="icon-sm" />
        </SelectTrigger>
        {/* drawn in place, inside the header cell: `popup_text` drops the
            header's own text style */}
        <SelectContent
          className={`bg-popover rounded-card shadow-floating text-gray-12 min-w-28 overflow-hidden z-floating outline-none ${popup_anim} ${popup_text}`}
        >
          {ITEMS.map((it) => (
            <SelectItem<FormStatusFilter>
              key={it.value}
              value={it.value}
              className="selector-opt text-sm not-forced-colors:outline-none"
            >
              <SelectItemText>{it.label}</SelectItemText>
            </SelectItem>
          ))}
        </SelectContent>
      </div>
    </Select>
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
