import { NavLink } from "react-router";

/** the steps that collect something — review itself has no row */
type TStep = 1 | 2 | 3 | 4;
type Props = {
  disabled: boolean;
  num: TStep;
  status?: string;
  /** the saved org slug, shown as its link text under the title */
  slug?: string | null;
};

export function Step({
  num,
  status = "Completed" /** not possible to visit this page without completing steps */,
  disabled,
  slug,
}: Props) {
  return (
    <div
      className={`grid grid-cols-[minmax(0,1fr)_auto] items-center py-4 sm:grid-cols-[1fr_auto_auto] sm:py-5 sm:pl-2 sm:pr-4 ${
        num === 1 ? "" : "border-t border-hairline"
      }`}
    >
      <div className="min-w-0 text-left">
        <p>{title[num]}</p>
        {slug && (
          // not a link: the page isn't live until approval
          // wrap-anywhere, not break-words: only it shrinks min-content, so the column stays clear of Update
          <p className="text-sm text-gray-11 wrap-anywhere">
            better.giving/
            <wbr />
            org/
            <wbr />
            {slug}
          </p>
        )}
      </div>

      <p className="text-sm text-success-subtle-fg font-semibold max-sm:row-start-2">
        {status}
      </p>

      <NavLink
        to={`../${num}`}
        className="btn btn-secondary ml-3 max-sm:row-span-2 max-sm:min-h-8 max-sm:px-3 max-sm:py-1 sm:ml-6 sm:min-w-32"
        aria-disabled={disabled}
      >
        Update
      </NavLink>
    </div>
  );
}

const title: { [key in TStep]: string } = {
  1: "Contact Details",
  2: "Organization",
  3: "Fiscal Sponsorship Agreement",
  4: "Banking",
};
