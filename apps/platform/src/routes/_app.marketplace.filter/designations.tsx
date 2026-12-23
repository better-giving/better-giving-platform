import { use_filters } from "#/pages/marketplace/use-filters";
import type { EndowDesignation } from "@/npo";
import { type FilterOption, FlatFilter } from "./common";

const options: FilterOption<EndowDesignation>[] = [
  { displayText: "Charity", key: "charity", value: "Charity" },
  {
    displayText: "Religious Organization",
    key: "religious-organization",
    value: "Religious Organization",
  },
  { displayText: "University", key: "university", value: "University" },
  { displayText: "Hospital", key: "hospital", value: "Hospital" },
  { displayText: "Other", key: "other", value: "Other" },
];

export default function Designations() {
  const { filters, set_filters } = use_filters();

  return (
    <FlatFilter
      label="NPO Type"
      selectedValues={filters.endow_designation ?? []}
      options={options}
      onChange={(value) =>
        set_filters((f) => ({ ...f, endow_designation: value }))
      }
    />
  );
}
