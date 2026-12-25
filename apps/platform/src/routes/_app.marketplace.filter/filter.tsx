import { Modal } from "@better-giving/ui";
import { X } from "lucide-react";
import { Link, useNavigate } from "react-router";
import { use_filters } from "#/pages/marketplace/use-filters";
import Categories from "./categories";
import Countries from "./countries";
import Designations from "./designations";
import KYCFilter from "./kyc-filter";

export default function Filter({ classes = "" }: { classes?: string }) {
  const { params } = use_filters();
  const navigate = useNavigate();

  return (
    <Modal
      open
      size="panel"
      title="Filters"
      onClose={() =>
        navigate(
          { pathname: "..", search: params.toString() },
          { replace: true, preventScrollReset: true }
        )
      }
      classes={`${classes} isolate bg-popover`}
    >
      <div className="flex items-center p-4 border-b border-hairline">
        <p className="font-bold mr-auto">Filters</p>
        <button
          type="button"
          title="Reset all filters to their default values."
          onClick={() =>
            navigate(
              { pathname: "..", search: "" },
              { replace: true, preventScrollReset: true }
            )
          }
          className="btn-ghost rounded px-2 py-1 text-gray-11 text-sm mr-2"
        >
          Clear Filters
        </button>
        <Link
          to={{ pathname: "..", search: params.toString() }}
          replace
          preventScrollReset
          aria-label="Close filters"
          className="btn-ghost glyph-btn size-8 active:text-primary"
        >
          <X className="icon-xl" />
        </Link>
      </div>

      <div className="px-4 py-4">
        <Countries />
      </div>

      <div className="px-2 divide-y divide-hairline">
        <Designations />
        <KYCFilter classes="mt-2" />
        <Categories classes="mt-2" />
      </div>
    </Modal>
  );
}
