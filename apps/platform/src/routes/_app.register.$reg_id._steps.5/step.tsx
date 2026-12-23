import { NavLink } from "react-router";
import { UrlText } from "#/components/url-text";

/** the steps that collect something — review itself has no row. `details`
 * is the u.s. fiscal sponsorship paths' own page: documents or the project */
type TStep = 1 | 2 | "details" | 3 | 4;
type Props = {
  disabled: boolean;
  num: TStep;
  status?: string;
  /** the saved org slug, shown as its link text under the title */
  slug?: string | null;
  /** the row's title where it depends on the org type */
  label?: string;
};

export function Step({
  num,
  status = "Completed" /** not possible to visit this page without completing steps */,
  disabled,
  slug,
  label,
}: Props) {
  return (
    <div
      className={`py-6 pl-2 pr-4 grid grid-cols-[1fr_auto_auto] items-center border-b ${
        num === 1 ? "border-t" : ""
      }`}
    >
      <div className="max-sm:contents mr-auto min-w-0 text-left">
        <p>{label ?? title[num]}</p>
        {slug && (
          // not a link: the page isn't live until approval
          // below sm it takes a row of its own: at 375 the column beside Update is narrower than "better.giving/"
          <p className="text-sm max-sm:row-start-3 max-sm:col-span-full max-sm:mt-2">
            <UrlText url={`better.giving/org/${slug}`} />
          </p>
        )}
      </div>

      <p className="text-success-subtle-fg font-semibold max-sm:row-start-2">
        {status}
      </p>

      <NavLink
        to={`../${num}`}
        className="min-w-32 ml-6 max-sm:row-span-2 btn-secondary btn"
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
  details: "Documents",
  3: "Fiscal Sponsorship Agreement",
  4: "Banking",
};
