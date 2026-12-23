import { FilterIcon } from "lucide-react";
import { NavLink } from "react-router";
import { use_filters } from "#/pages/marketplace/use-filters";
import { Search } from "./search";

export function Toolbar({ classes = "" }: { classes?: string }) {
  const { params } = use_filters();
  return (
    <div
      className={`${classes} grid grid-cols-2 md:grid-cols-[auto_1fr] gap-3`}
    >
      <NavLink
        replace
        preventScrollReset
        to={{ pathname: "filter", search: params.toString() }}
        className="btn btn-primary justify-start justify-self-start"
      >
        <FilterIcon className="mr-2 icon-md" />
        <span>Filters</span>
      </NavLink>
      <Search classes="order-first col-span-2 md:order-0 md:col-span-1" />
    </div>
  );
}
