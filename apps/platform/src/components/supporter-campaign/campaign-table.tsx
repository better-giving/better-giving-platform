import { to_usd } from "@better-giving/ui/helpers";
import { type ReactNode, useId } from "react";
import { Link } from "react-router";
import { type IRaised, Tile } from "./parts";

export interface ICampaignColumn {
  label: string;
  /** figures, read down at the end edge */
  numeric?: boolean;
  /** below @4xl: with its label (the default), on its own with the row's
   * actions at the end of its line, or as "by …" under the name */
  narrow?: "labeled" | "with_actions" | "byline";
  /** its width as a table, and its place in the list when that differs */
  classes: string;
}

export interface ICampaignTableRow {
  id: string;
  name: string;
  /** absent, the name is plain text */
  to?: string;
  /** opens `to` in a new tab */
  new_tab?: boolean;
  image: string | null;
  /** under the name */
  under?: string;
  /** one for each column; an empty one draws nothing */
  cells: ReactNode[];
  /** given the id of the name, for a control that names itself by the row */
  actions: (name_id: string) => ReactNode;
}

const NEW_TAB = { target: "_blank", rel: "noopener noreferrer" };

interface ICampaignTable {
  /** a section's title, in place of the "Campaign" header */
  heading?: string;
  columns: ICampaignColumn[];
  /** the width of the actions as a table */
  actions_classes: string;
  rows: ICampaignTableRow[];
  classes?: string;
}

/** campaigns as a table, and as a list with labeled facts where there is no
 * room for its columns */
export function CampaignTable(props: ICampaignTable) {
  const heading_id = useId();
  const beside = props.columns.some((c) => c.narrow === "with_actions");
  return (
    <div className={`@container ${props.classes ?? ""}`}>
      <table
        aria-labelledby={heading_id}
        className="w-full @max-4xl:block @4xl:table-fixed"
      >
        <thead
          className={props.heading ? "@max-4xl:block" : "@max-4xl:sr-only"}
        >
          <tr className="border-b border-hairline text-sm text-gray-11 @max-4xl:block">
            <th
              id={heading_id}
              scope="col"
              className="pb-3 text-start align-bottom font-medium @max-4xl:block"
            >
              {props.heading ? (
                <h2 className="text-lg font-bold text-gray-12">
                  {props.heading}
                </h2>
              ) : (
                "Campaign"
              )}
            </th>
            {props.columns.map((c) => (
              <th
                key={c.label}
                scope="col"
                className={`pb-3 align-bottom font-medium @max-4xl:sr-only ${c.numeric ? "text-end" : "text-start"} ${c.classes}`}
              >
                {c.label}
              </th>
            ))}
            <th
              scope="col"
              className={`@max-4xl:sr-only ${props.actions_classes}`}
            >
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody className="@max-4xl:block">
          {props.rows.map((row) => (
            <Row
              key={row.id}
              row={row}
              columns={props.columns}
              beside={beside}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Row({
  row,
  columns,
  beside,
}: {
  row: ICampaignTableRow;
  columns: ICampaignColumn[];
  beside: boolean;
}) {
  const name_id = useId();
  const byline = row.cells[columns.findIndex((c) => c.narrow === "byline")];
  return (
    <tr className="border-hairline not-last:border-b @max-4xl:grid @max-4xl:grid-cols-2 @max-4xl:items-center @max-4xl:gap-x-4 @max-4xl:gap-y-3 @max-4xl:py-5 @max-4xl:ps-16 @max-4xl:text-sm">
      <th
        scope="row"
        className="text-start text-base font-normal @max-4xl:col-span-full @max-4xl:-ms-16 @4xl:py-4 @4xl:pe-6"
      >
        <div className="flex items-start gap-4 @4xl:items-center">
          <Tile
            src={row.image}
            name={row.name}
            classes="size-12 rounded text-sm @4xl:size-14"
          />
          <div className="min-w-0">
            {row.to ? (
              <Link
                id={name_id}
                to={row.to}
                {...(row.new_tab && NEW_TAB)}
                className="rounded leading-snug font-bold wrap-anywhere hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                {row.name}
              </Link>
            ) : (
              <span
                id={name_id}
                className="leading-snug font-bold wrap-anywhere"
              >
                {row.name}
              </span>
            )}
            {row.under && (
              <p className="text-sm text-gray-11 wrap-anywhere">{row.under}</p>
            )}
            {byline && (
              <div className="text-sm text-gray-11 wrap-anywhere @4xl:hidden">
                by {byline}
              </div>
            )}
          </div>
        </div>
      </th>
      {columns.map((c, i) => {
        const cell = row.cells[i];
        const labeled = (c.narrow ?? "labeled") === "labeled";
        return (
          <td
            key={c.label}
            className={`@4xl:py-4 ${c.numeric ? "tabular-nums @4xl:text-end" : "@4xl:pe-6"} ${c.narrow === "with_actions" ? "@max-4xl:order-1" : ""} ${cell && c.narrow !== "byline" ? "" : "@max-4xl:hidden"} ${labeled ? "@max-4xl:order-2 @max-4xl:self-start" : ""} ${c.classes}`}
          >
            {labeled && (
              <span className="block text-gray-11 @4xl:hidden">{c.label}</span>
            )}
            {cell}
          </td>
        );
      })}
      <td
        className={`@4xl:py-4 @4xl:ps-6 ${beside ? "@max-4xl:order-1" : "@max-4xl:order-3 @max-4xl:col-span-full"}`}
      >
        <div
          className={`flex flex-wrap items-center gap-x-5 gap-y-2 @4xl:justify-end ${beside ? "@max-4xl:justify-end" : ""}`}
        >
          {row.actions(name_id)}
        </div>
      </td>
    </tr>
  );
}

/** a Raised cell: the goal under the figure in a table, after it in a list */
export const RaisedCell = ({ raised, goal }: IRaised) => (
  <span>
    {to_usd(raised)}
    {goal !== null && (
      <>
        {" "}
        <span className="@4xl:block @4xl:text-sm @4xl:text-gray-11">
          of {to_usd(goal)}
        </span>
      </>
    )}
  </span>
);

interface IRowAction {
  name_id: string;
  to: string;
  label: "Edit" | "View" | "Review";
  new_tab?: boolean;
}

/** a row's link, named with its campaign; "View" is quiet, the rest buttons */
export function RowAction({ name_id, to, label, new_tab }: IRowAction) {
  const id = useId();
  return (
    <Link
      to={to}
      {...(new_tab && NEW_TAB)}
      aria-labelledby={`${id} ${name_id}`}
      className={
        label === "View" ? "link text-sm font-semibold" : "btn btn-secondary"
      }
    >
      <span id={id}>{label}</span>
    </Link>
  );
}
