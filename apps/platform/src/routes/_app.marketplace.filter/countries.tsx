import { MultiCombo } from "@better-giving/ui";
import { use_filters } from "#/pages/marketplace/use-filters";
import { countries, country_names } from "@/constants/countries";

export default function Countries() {
  const { filters, set_filters } = use_filters();

  return (
    <MultiCombo
      label="Countries"
      values={filters.countries ?? []}
      on_change={(values) => set_filters((f) => ({ ...f, countries: values }))}
      options={country_names}
      render={(c) => (
        <>
          <span className="text-2xl">{countries[c]?.flag}</span>
          <span>{c}</span>
        </>
      )}
      classes={{ label: "text-sm font-semibold text-gray-11" }}
    />
  );
}
