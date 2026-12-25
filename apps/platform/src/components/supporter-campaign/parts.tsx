import { GoalBar, initials } from "@better-giving/ui";
import { to_usd } from "@better-giving/ui/helpers";
import type { ReactNode } from "react";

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
      <p className="text-base text-gray-11">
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
    <dl className={`grid gap-2 text-sm ${classes}`}>
      {shown.map((r) => (
        <div
          key={r.label}
          className={r.stacked ? "grid gap-1" : "flex items-baseline gap-4"}
        >
          <dt className={`shrink-0 text-gray-11 ${r.stacked ? "" : "w-1/3"}`}>
            {r.label}
          </dt>
          <dd className="min-w-0 wrap-anywhere">{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}
