import { CircleX } from "lucide-react";
import type { PropsWithChildren } from "react";
import { categories, sdgGroups } from "#/constants/unsdgs";
import { use_filters } from "#/pages/marketplace/use-filters";
import type { UnSdgNum } from "@/schemas";
import { CLEAR_ALL } from "./toolbar/search";

export function ActiveFilters() {
  const { filters, set_filters } = use_filters();

  const endowDesignations = (filters.endow_designation || []).map(
    (designation) => (
      <Item
        key={designation}
        onRemove={() =>
          set_filters((f) => ({
            ...f,
            endow_designation: f.endow_designation?.filter(
              (val) => val !== designation
            ),
          }))
        }
      >
        {designation}
      </Item>
    )
  );

  const activeGroups = sdgGroups
    .filter(([, sdgs]) =>
      sdgs.every((sdg) => (filters.sdgs || []).includes(sdg))
    )
    .map(([g]) => g);

  const sdgFilters = activeGroups.map((groupNum) => (
    <Item
      key={groupNum}
      onRemove={() =>
        set_filters((f) => ({
          ...f,
          sdgs: f.sdgs?.filter(
            (x) => !categories[groupNum].sdgs.includes(x as UnSdgNum)
          ),
        }))
      }
    >
      {categories[groupNum].name}
    </Item>
  ));

  const countryFilters = (filters.countries || []).map((country) => (
    <Item
      key={country}
      onRemove={() =>
        set_filters((f) => ({
          ...f,
          countries: f.countries?.filter((c) => c !== country),
        }))
      }
    >
      {country}
    </Item>
  ));

  const kycFilters = (filters.kyc_only || []).map((kyc) => (
    <Item
      key={`${kyc}`}
      onRemove={() => {
        set_filters((f) => ({
          ...f,
          kyc_only: f.kyc_only?.filter((v) => v !== kyc),
        }));
      }}
    >
      {kyc ? "KYC" : "No KYC"}
    </Item>
  ));

  const items = endowDesignations
    .concat(sdgFilters)
    .concat(countryFilters)
    .concat(kycFilters);

  return (
    <div className="flex flex-wrap gap-1">
      {items}
      {items.length >= 2 && (
        <button
          type="button"
          onClick={() => set_filters(() => ({ query: "", page: 1 }), CLEAR_ALL)}
          className="text-primary hover:text-primary/80 text-sm ml-1"
        >
          Clear all
        </button>
      )}
    </div>
  );
}

function Item({ children, onRemove }: PropsWithChildren<{ onRemove(): void }>) {
  return (
    <button
      type="button"
      onClick={onRemove}
      className="flex items-center gap-2 border border-gray-7 hover:border-gray-8 select-none rounded-full capitalize text-xs py-1 pl-3 pr-1.5 text-gray-11 bg-gray-3 hover:bg-gray-4 active:bg-gray-5"
    >
      <span>{children}</span>
      <CircleX className="icon-xl" />
    </button>
  );
}
