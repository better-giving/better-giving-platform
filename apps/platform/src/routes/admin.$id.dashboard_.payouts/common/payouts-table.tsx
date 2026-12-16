import { EmptyRow, LoadMoreRow } from "@better-giving/ui";
import { format } from "date-fns";
import { ArrowRightIcon } from "lucide-react";
import {
  amount_cls,
  arrow_cls,
  PayoutStatusCell,
} from "#/components/returned-payout";
import type { IPaginator } from "#/types/components";
import { humanize } from "@/helpers/decimal";
import type { IPayout } from "@/payouts";
import { desc } from "./desc";

export interface IPayoutsTable extends IPaginator<IPayout> {}

/** under 640px each payout is two lines instead of a row that scrolls: the
 * amount and status over where it came from and when. a row with one cell
 * across (empty, load more) keeps the table's width */
const stacked = {
  table: [
    "max-sm:block max-sm:[&_:is(tbody,tfoot)]:block",
    "max-sm:[&_:is(tr:has(>[colspan]),[colspan])]:block",
  ].join(" "),
  row: [
    "max-sm:grid max-sm:grid-cols-[22px_minmax(0,1fr)_auto] max-sm:gap-y-0.5 max-sm:px-4 max-sm:py-3",
    "max-sm:[grid-template-areas:'arrow_amount_status'_'._from_date']",
    "max-sm:border-hairline max-sm:not-first:border-t max-sm:*:border-0 max-sm:*:p-0",
    // the row's own tint: its cells leave gaps here
    "max-sm:hover:bg-gray-4",
  ].join(" "),
};

export function PayoutsTable({
  items,
  classes = "",
  disabled,
  loading,
  load_next,
}: IPayoutsTable) {
  return (
    <div className={`${classes} table-scroll`}>
      <table className={`table ${stacked.table}`}>
        <thead className="max-sm:hidden">
          <tr>
            {/* icon: no header, and no width when there are no rows */}
            <th className="w-0 p-0" />
            <th>Amount</th>
            <th>From</th>
            <th>Date</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {items.length === 0 ? (
            <EmptyRow col_span={5}>No payouts yet</EmptyRow>
          ) : (
            items.map((payout, idx) => (
              <tr key={idx} className={stacked.row}>
                <td className="w-8 max-sm:self-center max-sm:[grid-area:arrow]">
                  <ArrowRightIcon
                    className={`inline ${arrow_cls(payout)} icon-sm`}
                  />
                </td>
                <td className="max-sm:text-base max-sm:[grid-area:amount]">
                  <span className={amount_cls(payout)}>
                    ${humanize(payout.amount)}
                  </span>
                </td>
                <td className="max-sm:text-gray-11 max-sm:[grid-area:from]">
                  {desc(payout)}
                </td>
                <td className="whitespace-nowrap max-sm:ps-3! max-sm:text-end max-sm:text-gray-11 max-sm:[grid-area:date]">
                  {format(payout.date, "PP")}
                </td>
                <td className="max-sm:text-end max-sm:[grid-area:status]">
                  <PayoutStatusCell payout={payout} />
                </td>
              </tr>
            ))
          )}
        </tbody>
        {load_next && (
          <LoadMoreRow
            col_span={5}
            disabled={disabled}
            loading={loading}
            on_load_next={load_next}
          />
        )}
      </table>
    </div>
  );
}
