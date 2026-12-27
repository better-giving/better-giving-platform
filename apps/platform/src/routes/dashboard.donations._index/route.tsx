import { ColumnFilter, FilterChips } from "@better-giving/ui";
import {
  filter_chips,
  filter_name,
  without_value,
} from "@better-giving/ui/helpers";
import { href, Outlet, useNavigation, useSearchParams } from "react-router";
import { CacheRoute, createClientLoaderCache } from "remix-client-cache";
import { CsvExporter } from "#/components/csv-exporter";
import { use_live_params } from "#/hooks/use-live-params";
import { use_table } from "#/hooks/use-table";
import type { Route } from "./+types/route";
import type { IRow } from "./helpers";
import {
  parse_status,
  STATUS,
  STATUS_DEFAULT,
  type StatusKey,
  status_param,
  toggle_status,
} from "./status";
import { Table } from "./table";

export { loader } from "./api";
export const clientLoader = createClientLoaderCache<Route.ClientLoaderArgs>();

export { ErrorBoundary } from "#/components/error";

const csv_headers: { key: keyof IRow; label: string }[] = [
  { key: "id", label: "id" },
  { key: "date", label: "date" },
  { key: "status", label: "status" },
  { key: "recipient_name", label: "recipient" },
  { key: "recipient_id", label: "recipient id" },
  { key: "program_name", label: "program" },
  { key: "program_id", label: "program id" },
  { key: "currency", label: "currency" },
  { key: "amount", label: "amount" },
  { key: "usd_value", label: "usd value" },
  { key: "payment_method", label: "payment method" },
  { key: "frequency", label: "frequency" },
];

const ALL = "All statuses";

const status_funnel = () =>
  document.querySelector<HTMLElement>("[data-filter-trigger=status]");

export default CacheRoute(Donations);
function Donations({ loaderData }: Route.ComponentProps) {
  const { user, ...page1 } = loaderData;
  const loading = useNavigation().state === "loading";

  // the rows on screen, their empty text and View More
  const [params] = useSearchParams();
  const shown_status = params.get("status");

  // the filter's controls and the export
  const [live, set_live] = use_live_params();
  const status = parse_status(live.get("status"));
  const status_query = status_param(status);
  const set_status = (next: StatusKey[]) =>
    set_live(
      (p) => {
        const value = status_param(next);
        if (value) p.set("status", value);
        else p.delete("status");
        // a cursor belongs to the filter it was made under
        p.delete("next");
        return p;
      },
      { replace: true, preventScrollReset: true }
    );

  const chips = filter_chips([
    {
      group: "status",
      label: "Status",
      options: STATUS,
      selected: status,
      default_sel: STATUS_DEFAULT,
      all_label: ALL,
    },
  ]);

  const { node } = use_table({
    // two filters can share a first page: rows View More added under one must
    // not stay on under the other
    filter_key: [
      shown_status,
      page1.next,
      page1.items.length,
      page1.items[0]?.id,
    ].join("|"),
    table: (props) => (
      <Table
        {...props}
        filtered={parse_status(shown_status).length > 0}
        status_filter={
          <ColumnFilter
            id="status"
            options={STATUS}
            selected={status}
            all_label={ALL}
            all_state={status.length === 0 ? true : "mixed"}
            on_all={() => set_status(STATUS_DEFAULT)}
            on_toggle={(value, next) =>
              set_status(toggle_status(status, value, next))
            }
            aria_label={filter_name("Status", status, STATUS, ALL)}
            active={status.length > 0}
            disabled={loading}
          />
        }
      />
    ),
    page1,
    gen_loader: (load, next) => () => {
      const copy = new URLSearchParams(params);
      if (next) copy.set("next", next.toString());
      load(`?index&${copy.toString()}`);
    },
  });

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-4">
        <FilterChips
          chips={chips}
          on_remove={(i) =>
            set_status(without_value(status, chips[i].value, STATUS_DEFAULT))
          }
          on_clear={() => set_status(STATUS_DEFAULT)}
          fallback_focus={status_funnel}
        />
        <CsvExporter
          classes="ml-auto"
          headers={csv_headers}
          href={`${href("/dashboard/donations/export")}${status_query ? `?status=${status_query}` : ""}`}
          filename="my_donations.csv"
          statuses={STATUS.filter((x) => status.includes(x.value)).map(
            (x) => x.label
          )}
        />
      </div>
      {/* View More spans the table: held to the width on screen, its label
          stays in view on a phone */}
      <div className="table-scroll [&_tfoot_button]:sticky [&_tfoot_button]:left-0 [&_tfoot_button]:max-w-[100cqi]">
        <Outlet />
        {node}
      </div>
    </>
  );
}
