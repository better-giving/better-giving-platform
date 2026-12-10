import { EmptyState } from "@better-giving/ui";
import { useFetchers } from "react-router";
import type { IFundItem } from "@/campaign";
import { FundItem } from "./fund-item";

interface IFundsList {
  funds: IFundItem[];
  endow_id: number;
  platform_admin: boolean;
  /** the supporter campaign shown first on the Better Giving page, if any */
  featured_id?: string | null;
}

export function FundsList({
  funds,
  endow_id,
  platform_admin,
  featured_id,
}: IFundsList) {
  const shown_featured = use_shown_featured(featured_id ?? null);
  return (
    <>
      <div className="grid gap-1 text-sm text-gray-11">
        <p>
          These are campaigns people started for your nonprofit. You can leave
          any you don't want to receive from.
        </p>
        {funds.length > 0 && (
          <p>Feature one to show it first on your Better Giving page.</p>
        )}
      </div>
      {funds.length === 0 ? (
        <EmptyState classes="mt-4" heading="No supporter campaigns yet">
          Campaigns people start for your nonprofit will show up here.
        </EmptyState>
      ) : (
        <ul className="grid gap-3">
          {funds.map((fund) => (
            <FundItem
              key={fund.id}
              {...fund}
              isEditor={platform_admin || fund.npo_owner === endow_id}
              isSelf={fund.npo_owner === endow_id}
              featured={fund.id === shown_featured}
            />
          ))}
        </ul>
      )}
    </>
  );
}

/** the featured id the rows show: the latest star press in flight, until the
 * reload confirms it, so moving the star never shows two starred rows */
function use_shown_featured(featured_id: string | null): string | null {
  const pressed = useFetchers()
    .map((f) => f.formData)
    .filter((fd) => fd?.has("feature_fund_id"))
    .at(-1);
  if (!pressed) return featured_id;
  const id = String(pressed.get("feature_fund_id"));
  if (pressed.get("featured") === "true") return id;
  return id === featured_id ? null : featured_id;
}
