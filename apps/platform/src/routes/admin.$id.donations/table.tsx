import { EmptyRow, LoadMoreRow } from "@better-giving/ui";
import { Arrow, Content, Tooltip } from "@better-giving/ui/tooltip";
import { InfoIcon, SparklesIcon } from "lucide-react";
import type { IPaginator } from "#/types/components";
import { app_name } from "@/constants/env";
import type { IAllocation } from "@/donations";
import { AllocationDonut } from "./allocation";
import type { IRow } from "./helpers";
import { Row } from "./row";

interface Props extends IPaginator<IRow> {
  allocation: IAllocation;
}

export function Table({
  items,
  load_next,
  loading,
  disabled,
  allocation,
}: Props) {
  return (
    <table className="table">
      <thead>
        <tr>
          <th>Date</th>
          <th>Program</th>
          <th>Origin</th>
          <th>Method</th>
          <th className="num">Amount</th>
          <th className="num">
            <div className="flex items-center justify-end gap-x-1">
              <span>Fees </span>
              <Tooltip
                tip={
                  <Content className="max-w-sm text-sm">
                    <p className="text-xs font-semibold">
                      Base fee{" "}
                      <span className="text-primary text-xs font-bold">
                        1.5%
                      </span>
                    </p>
                    <p className="mb-4">
                      Charged when {app_name} tip screen is disabled at the time
                      of donation
                    </p>
                    <p className="text-xs font-semibold">
                      Fiscal sponsorship fee{" "}
                      <span className="text-primary text-xs font-bold">
                        2.9%
                      </span>
                    </p>
                    <p className="text-xs font-semibold mt-4">Processing fee</p>
                    <p>Charged by payment processor (Stripe, Chariot, etc.)</p>
                    <p>
                      Covered by donor
                      <SparklesIcon className="fill-success stroke-success ml-1 inline icon-xs" />
                    </p>
                    <Arrow />
                  </Content>
                }
              >
                <InfoIcon className="text-gray-11 icon-sm" />
              </Tooltip>
            </div>
          </th>
          <th className="num">Net</th>
          {/* named here, or the link inside becomes part of the column's name */}
          <th abbr="Allocation" aria-label="Allocation">
            <div className="flex items-center gap-x-1">
              Allocation
              <AllocationDonut
                allocation={allocation}
                classes="@max-5xl/donations:hidden"
              />
            </div>
          </th>
          <th>Donor</th>
        </tr>
      </thead>
      <tbody>
        {items.length === 0 && (
          <EmptyRow col_span={9}>No donations yet</EmptyRow>
        )}
        {items.map((record) => (
          <tr key={record.id}>
            <Row {...record} />
          </tr>
        ))}
      </tbody>
      {load_next && (
        <LoadMoreRow
          col_span={9}
          disabled={disabled}
          loading={loading}
          on_load_next={load_next}
        />
      )}
    </table>
  );
}
