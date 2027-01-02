import { to_usd } from "@better-giving/ui/helpers";
import { SparklesIcon } from "lucide-react";
import { to_units } from "@/helpers/decimal";
import type { IFees } from "./helpers";

const fee_usd = (n: number) => to_usd(to_units(n, 2) / 100, 2);

interface Props extends IFees {
  classes?: string;
}

export function Fees({ classes = "", ...f }: Props) {
  const covered_by_donor = f.processing_allowance > 0;
  if (!(f.base > 0 || f.fsa > 0 || f.processing > 0)) {
    return <span className={classes}>{to_usd(0, 2)}</span>;
  }
  return (
    <div className={`${classes} grid gap-y-2 text-xs`}>
      {f.base > 0 && (
        <div>
          <p className="text-xs text-gray-11">Base</p>
          <span>{fee_usd(f.base)}</span>
        </div>
      )}
      {f.fsa > 0 && (
        <div>
          <p className="text-xs text-gray-11">Fiscal sponsorship</p>
          <span>{fee_usd(f.fsa)}</span>
        </div>
      )}
      {f.processing > 0 && (
        <div>
          <p className="text-xs text-gray-11">Processing</p>
          <p className="flex items-center justify-end">
            <span
              className={`${covered_by_donor ? "line-through text-gray-11" : ""}`}
            >
              {fee_usd(f.processing)}
            </span>
            {covered_by_donor && (
              <SparklesIcon className="fill-success stroke-success ml-1 icon-xs" />
            )}
          </p>
        </div>
      )}
    </div>
  );
}
