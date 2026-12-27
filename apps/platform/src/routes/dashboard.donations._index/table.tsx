import { Button, EmptyRow, ExtLink, LoadMoreRow } from "@better-giving/ui";
import { Arrow, Content, Tooltip } from "@better-giving/ui/tooltip";
import { ArrowDownToLine, InfoIcon } from "lucide-react";
import type { ReactNode } from "react";
import { href, Link } from "react-router";
import { cancelled_note } from "#/components/cancelled-note";
import { Money } from "#/components/money";
import { PaymentResumer } from "#/pages/user-dashboard/donations/payment-resumer";
import type { IPaginator } from "#/types/components";
import { is_cancelled_duplicate, is_reversed } from "@/donations";
import { toPP } from "@/helpers/date";
import { type IRow, status_label, status_text_color } from "./helpers";

interface Props extends IPaginator<IRow> {
  /** the control in the Status header */
  status_filter?: ReactNode;
  /** a status filter is on. a filtered table that came back empty says
   *  nothing about whether the account has donations. */
  filtered?: boolean;
}

export function Table({
  items,
  classes = "",
  disabled,
  loading,
  load_next,
  status_filter,
  filtered,
}: Props) {
  return (
    <div className={classes}>
      <table className="table">
        <thead>
          <tr>
            <th>Date</th>
            {/* named here, or the filter's button becomes part of the column's
                name */}
            <th abbr="Status" aria-label="Status">
              <span className="inline-flex items-center gap-1">
                Status
                {status_filter}
              </span>
            </th>
            <th>Recipient</th>
            <th>Amount</th>
            <th>Method</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {items.length === 0 ? (
            filtered ? (
              <EmptyRow col_span={6}>No donations match this filter</EmptyRow>
            ) : (
              <EmptyRow
                col_span={6}
                heading="No donations yet"
                action={
                  <Button variant="primary" to={href("/marketplace")}>
                    Browse nonprofits
                  </Button>
                }
              >
                Pick a nonprofit and your first donation shows up here.
              </EmptyRow>
            )
          ) : (
            items.map((row) => {
              const duplicate = is_cancelled_duplicate(
                row.status,
                row.dist_status
              );
              return (
                <tr key={row.id}>
                  <td className="whitespace-nowrap">
                    {row.date ? toPP(row.date) : "--"}
                  </td>
                  <td className="whitespace-nowrap">
                    <span
                      className={`text-sm font-medium ${status_text_color(row.status)}`}
                    >
                      {status_label(row.status)}
                    </span>
                    {duplicate && (
                      <Tooltip
                        tip={
                          <Content className="max-w-xs text-xs">
                            <Arrow />
                            {cancelled_note("donor")}
                          </Content>
                        }
                      >
                        <InfoIcon className="inline ml-1 text-gray-11 icon-sm" />
                      </Tooltip>
                    )}
                  </td>
                  <td>
                    {row.recipient_type === "npo" ? (
                      <Link
                        to={href("/org/:org", {
                          org: row.recipient_id,
                        })}
                        className="flex items-center justify-between gap-1 link"
                      >
                        <span className="truncate max-w-48">
                          {row.recipient_name}
                        </span>
                      </Link>
                    ) : (
                      <Link
                        to={href("/campaigns/:fund_id", {
                          fund_id: row.recipient_id,
                        })}
                        className="flex items-center justify-between gap-1 link"
                      >
                        <span className="truncate max-w-48">
                          {row.recipient_name}
                        </span>
                      </Link>
                    )}
                    {row.program_id && row.recipient_type === "npo" && (
                      <Link
                        className="link"
                        to={href("/org/:org/program/:program_id", {
                          org: row.recipient_id,
                          program_id: row.program_id,
                        })}
                      >
                        {row.program_name}
                      </Link>
                    )}
                  </td>
                  <td>
                    {row.amount == null ? (
                      "—"
                    ) : (
                      <Money
                        classes={
                          is_reversed(row.status) || duplicate
                            ? "line-through text-destructive-subtle-fg"
                            : ""
                        }
                        amount={row.amount}
                        currency={row.currency}
                        amount_usd={row.usd_value}
                      />
                    )}
                    <p className="text-xs first-letter:uppercase">
                      {row.frequency}
                    </p>
                  </td>
                  <td className="capitalize whitespace-nowrap">
                    {row.payment_method}
                  </td>
                  <td className="whitespace-nowrap">
                    <RowAction row={row} />
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
        {load_next && (
          <LoadMoreRow
            col_span={6}
            disabled={disabled}
            loading={loading}
            on_load_next={load_next}
          />
        )}
      </table>
    </div>
  );
}

/** contextual action: receipt for settled, payment resumer for intent/pending */
function RowAction({ row }: { row: IRow }) {
  // a refunded gift has no tax receipt, and its stripe via_extra is a stale
  // bank-verification link, so it gets no action at all
  if (is_reversed(row.status)) return null;

  // settled: tax receipt, emailed from the detail route's form
  if (row.status === "settled") {
    return (
      <Link
        to={row.id}
        aria-label="View receipt"
        className="w-full flex justify-center"
      >
        <ArrowDownToLine className="icon-xl" />
      </Link>
    );
  }

  // crypto intent: finish paying
  if (
    row.status === "intent" &&
    row.via_id.startsWith("crypto") &&
    row.via_extra
  ) {
    return <PaymentResumer payment_id={row.via_extra} />;
  }

  // stripe bank verification: the requires-action webhook writes the link with
  // status intent and never clears it, so a later status leaves it stale
  if (
    row.status === "intent" &&
    row.via_id.startsWith("stripe") &&
    row.via_extra
  ) {
    return (
      <ExtLink href={row.via_extra} className="text-xs link font-semibold">
        Verify Bank
      </ExtLink>
    );
  }

  return null;
}
