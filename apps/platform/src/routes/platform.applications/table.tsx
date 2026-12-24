import {
  aria_sort,
  EmptyRow,
  LoadMoreRow,
  SortHeader,
} from "@better-giving/ui";
import { Folder } from "lucide-react";
import { href, NavLink, useNavigation, useSearchParams } from "react-router";
import type { IPaginator } from "#/types/components";
import { toPP } from "@/helpers/date";
import type { IReg, TStatus } from "@/reg";
import { Progress } from "@/reg/progress";
import {
  agreement_signed,
  awaiting_signature,
  type TRegsSortKey,
} from "@/reg/schema";

interface Props extends IPaginator<IReg> {
  empty_msg?: string;
  /** the `STRIPE_CONNECT_ROUTING` switch, for each draft's step dots */
  connect_routing: boolean;
}

const step_labels = ["Contact", "Org", "Documents", "Banking"];

export function Table({
  items,
  classes = "",
  disabled,
  loading,
  load_next,
  empty_msg = "No applications found",
  connect_routing,
}: Props) {
  const [params, setParams] = useSearchParams();
  const navigating = useNavigation().state !== "idle";
  // no sort params is the loader's default order: updated_at, newest first.
  // the table is always sorted, so that column shows as the sorted one
  const sort_key = (params.get("sort_key") ?? "updated_at") as TRegsSortKey;
  const sort_dir = params.get("sort_dir") === "asc" ? "asc" : "desc";
  const direction_of = (key: TRegsSortKey) =>
    sort_key === key ? sort_dir : null;
  // the detail page takes the list's view, so its Back returns to it
  const view_params = new URLSearchParams(params);
  view_params.delete("next");
  const view = view_params.size ? `?${view_params}` : "";

  const on_sort = (key: TRegsSortKey) => (next: "asc" | "desc" | null) => {
    // cycle="two" never asks for null
    if (next === null) return;
    const copy = new URLSearchParams(params);
    copy.set("sort_key", key);
    copy.set("sort_dir", next);
    copy.delete("next");
    setParams(copy);
  };

  return (
    <div className={`${classes} table-scroll`}>
      <table className="table">
        <thead>
          <tr className="whitespace-nowrap">
            <th scope="col" aria-sort={aria_sort(direction_of("o_name"))}>
              <SortHeader
                direction={direction_of("o_name")}
                on_sort={on_sort("o_name")}
                first_direction="desc"
                cycle="two"
                disabled={navigating}
              >
                Nonprofit name
              </SortHeader>
            </th>
            <th scope="col" aria-sort={aria_sort(direction_of("updated_at"))}>
              <SortHeader
                direction={direction_of("updated_at")}
                on_sort={on_sort("updated_at")}
                first_direction="desc"
                cycle="two"
                disabled={navigating}
              >
                Last updated
              </SortHeader>
            </th>
            <th scope="col" aria-sort={aria_sort(direction_of("o_hq_country"))}>
              <SortHeader
                direction={direction_of("o_hq_country")}
                on_sort={on_sort("o_hq_country")}
                first_direction="desc"
                cycle="two"
                disabled={navigating}
              >
                HQ country
              </SortHeader>
            </th>
            <th scope="col" aria-sort={aria_sort(direction_of("status"))}>
              <SortHeader
                direction={direction_of("status")}
                on_sort={on_sort("status")}
                first_direction="desc"
                cycle="two"
                disabled={navigating}
              >
                Registration status
              </SortHeader>
            </th>
            <th scope="col">
              <span className="flex justify-center">Details</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {items.length === 0 ? (
            <EmptyRow col_span={5}>{empty_msg}</EmptyRow>
          ) : (
            items.map((row) => (
              <tr key={row.id} className="text-sm">
                <td>{row.o_name}</td>
                <td className="whitespace-nowrap">{toPP(row.updated_at)}</td>
                <td>{row.o_hq_country}</td>
                <td>
                  <Status
                    status={row.status}
                    reg={row}
                    connect_routing={connect_routing}
                  />
                </td>
                <td>
                  <NavLink
                    to={
                      row.status === "01"
                        ? href("/register/:reg_id", { reg_id: row.id })
                        : `${href("/platform/applications/:id", { id: row.id })}${view}`
                    }
                    className="text-center w-full inline-block [.pending]:text-gray-11 link"
                  >
                    <Folder
                      aria-label="application details"
                      className="inline-block icon-xl"
                    />
                  </NavLink>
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

const dot_color: { [key in TStatus]: string } = {
  "03": "bg-success",
  "02": "bg-warning",
  "04": "bg-destructive",
  "01": "bg-gray-11",
};

const text_color: { [key in TStatus]: string } = {
  "03": "text-success-subtle-fg",
  "02": "text-warning-subtle-fg",
  "04": "text-destructive-subtle-fg",
  "01": "text-gray-11",
};

const text: { [key in TStatus]: string } = {
  "03": "Approved",
  "02": "Under review",
  "04": "Rejected",
  "01": "Incomplete",
};

/** where a fiscal sponsorship in review is with its agreement, once sent */
const agreement_status = (reg: IReg) =>
  awaiting_signature(reg)
    ? "Waiting for signature"
    : agreement_signed(reg)
      ? "Agreement signed"
      : undefined;

interface IStatusProps {
  status: TStatus;
  reg: IReg;
  connect_routing: boolean;
}

function Status({ status, reg, connect_routing }: IStatusProps) {
  const progress = status === "01" ? new Progress(reg, connect_routing) : null;

  return (
    <div className="inline-flex flex-col items-center gap-1.5">
      <span
        className={`${text_color[status]} inline-flex items-center gap-1.5 text-xs font-medium`}
      >
        <span
          className={`${dot_color[status]} size-2 rounded-full inline-block shrink-0`}
        />
        {agreement_status(reg) ?? text[status]}
      </span>
      {progress && (
        <div
          className="flex items-center gap-1"
          title={`Step ${progress.step} of 5`}
        >
          {progress.steps.map((done, i) => (
            <div
              key={i}
              className={`h-1 w-3 rounded-full ${done ? "bg-primary" : "bg-gray-4"}`}
              title={`${step_labels[i]}: ${done ? "done" : "pending"}`}
            />
          ))}
        </div>
      )}
    </div>
  );
}
