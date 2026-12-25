import { GoalBar, initials } from "@better-giving/ui";
import { to_usd } from "@better-giving/ui/helpers";
import { Fragment, type ReactNode } from "react";

/** a rare, destructive action that stays quiet beside the others */
export const quiet_destructive =
  "cursor-pointer rounded py-1 text-sm font-semibold text-destructive-subtle-fg hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:text-gray-11 disabled:no-underline";

interface ITile {
  src: string | null;
  /** its initials show while there is no image */
  name: string;
  /** size, corner and initials size */
  classes: string;
}

/** a campaign's picture beside its visible name */
export function Tile({ src, name, classes }: ITile) {
  return (
    <span
      aria-hidden
      className={`relative grid shrink-0 place-items-center overflow-hidden bg-secondary font-bold text-accent-12 ${classes}`}
    >
      {initials(name)}
      {src && (
        <img
          src={src}
          alt=""
          className="absolute inset-0 size-full object-cover"
        />
      )}
    </span>
  );
}

export interface IRaised {
  raised: number;
  /** null draws the figure alone, without a bar */
  goal: number | null;
}

export function Raised({ raised, goal }: IRaised) {
  return (
    <div className="grid gap-3">
      <p className="text-sm text-gray-11">
        <span className="text-xl font-bold text-gray-12 tabular-nums">
          {to_usd(raised)}
        </span>{" "}
        {goal === null ? "raised" : `raised of ${to_usd(goal)} goal`}
      </p>
      {goal !== null && <GoalBar raised={raised} goal={goal} />}
    </div>
  );
}

export interface ILabeledRow {
  label: string;
  /** a row without a value is left out */
  value: ReactNode;
  /** the value sits under its label, at full width */
  stacked?: boolean;
}

interface ILabeledRows {
  rows: ILabeledRow[];
  classes?: string;
}

export function LabeledRows({ rows, classes = "" }: ILabeledRows) {
  const shown = rows.filter((r) => r.value);
  if (shown.length === 0) return null;
  return (
    <dl
      className={`grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-1.5 text-sm ${classes}`}
    >
      {shown.map((r) => (
        <div
          key={r.label}
          className={`col-span-full grid ${r.stacked ? "gap-1" : "grid-cols-subgrid items-baseline"}`}
        >
          <dt className="text-gray-11">{r.label}</dt>
          <dd className="min-w-0 wrap-anywhere">{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** an address that breaks after a slash or a hyphen before anywhere else */
export const Address = ({ address }: { address: string }) =>
  address.split(/(?<=[/-])/).map((part, i) => (
    <Fragment key={i}>
      {part}
      <wbr />
    </Fragment>
  ));
