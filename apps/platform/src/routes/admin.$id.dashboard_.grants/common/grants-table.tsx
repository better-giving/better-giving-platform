import { EmptyRow, LoadMoreRow } from "@better-giving/ui";
import { format } from "date-fns";
import { SectionLink } from "#/components/org-page/section-link";
import { GrantAmount } from "#/components/returned-payout";
import type { IPaginator } from "#/types/components";
import { humanize } from "@/helpers/decimal";
import type { IGrantRunDeductions } from "$/pg/queries/owed-history";
import type { GrantRow } from "$/pg/queries/payout";

export interface IGrantLine extends GrantRow {
  /** set when the grant recovered anything owed */
  run?: IGrantRunDeductions;
}

export interface Props extends IPaginator<IGrantLine> {}

const usd = (n: number) => `$${humanize(n)}`;

export function GrantsTable({
  items,
  classes = "",
  disabled,
  loading,
  load_next,
}: Props) {
  return (
    <div className={`${classes} table-scroll`}>
      <table className="table">
        <thead>
          <tr>
            <th>Amount</th>
            <th>Date</th>
          </tr>
        </thead>
        <tbody>
          {items.length === 0 ? (
            <EmptyRow col_span={2}>No grants yet</EmptyRow>
          ) : (
            items.map((payout, idx) => (
              <tr key={idx}>
                <td>
                  <GrantAmount grant={payout} amount={usd(payout.amount)} />
                  {payout.run && payout.run.deductions.length > 0 && (
                    <ul className="text-sm text-gray-11">
                      <li>Gross {usd(payout.run.gross)}</li>
                      {payout.run.deductions.map((d) => (
                        <li key={d.owed_id}>
                          {d.usd < 0
                            ? "Paid back for gift "
                            : "Deducted for gift "}
                          <SectionLink id={`owed-${d.owed_id}`} classes="link">
                            {d.donation_id}
                          </SectionLink>{" "}
                          {d.usd < 0 ? `+${usd(-d.usd)}` : `-${usd(d.usd)}`}
                        </li>
                      ))}
                      <li>Net {usd(payout.run.net)}</li>
                    </ul>
                  )}
                </td>
                <td>{format(payout.date, "PP")}</td>
              </tr>
            ))
          )}
        </tbody>
        {load_next && (
          <LoadMoreRow
            col_span={2}
            disabled={disabled}
            loading={loading}
            on_load_next={load_next}
          />
        )}
      </table>
    </div>
  );
}
