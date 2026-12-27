import {
  BlockNote,
  Button,
  DateRangeField,
  DescriptionList,
  Modal,
  ModalFoot,
} from "@better-giving/ui";
import { useEffect, useId, useRef, useState } from "react";
import { report_error } from "@/errors/report";
import { json_ok } from "@/helpers/https";
import { type IHeader, save_csv } from "./csv";
import {
  is_segment,
  next_segment,
  type Side,
  typed_dates,
} from "./typed-dates";

interface IExportDialog {
  href: string;
  headers: IHeader[];
  filename: string;
  statuses?: string[];
  open: boolean;
  on_close: () => void;
  /** see `Modal`'s `returnFocusFallback` */
  return_focus: () => HTMLElement | null;
}

/** on touch, focus in a date brings the keyboard up over the dialog */
const fine_pointer = () => matchMedia("(pointer: fine)").matches;

function date_error(
  unfinished: Side[],
  start: string,
  end: string
): string | undefined {
  if (unfinished.length === 2) return "Finish both dates, or clear them.";
  if (unfinished.length === 1)
    return `Finish the ${unfinished[0]} date, or clear it.`;
  if (start && end && end < start)
    return "The end date must be on or after the start date.";
}

export function ExportDialog({
  href,
  headers,
  filename,
  statuses = [],
  open,
  on_close,
  return_focus,
}: IExportDialog) {
  const uid = useId();
  const [failed_id, none_id] = [`${uid}failed`, `${uid}none`];
  const title = useRef<HTMLHeadingElement>(null);
  const dates = useRef<HTMLDivElement>(null);
  const export_button = useRef<HTMLButtonElement>(null);
  const request = useRef<AbortController | null>(null);

  const [{ start, end }, set_range] = useState({ start: "", end: "" });
  const [unfinished, set_unfinished] = useState<Side[]>([]);
  // the dates are first judged on Export
  const [checked, set_checked] = useState(false);
  const [exporting, set_exporting] = useState(false);
  const [outcome, set_outcome] = useState<"failed" | "none">();

  useEffect(() => () => request.current?.abort(), []);

  const error = checked ? date_error(unfinished, start, end) : undefined;

  const on_enter = (at: HTMLElement) => {
    // a touch keyboard's Enter key is labelled "Next" in a date: it goes on to
    // the next segment, and exports from the last
    const next = fine_pointer() ? null : next_segment(at, dates.current);
    if (next) return next.focus();
    export_button.current?.focus();
    // the date takes a one-digit month or day as whole once focus has left it,
    // and shows it a render later
    requestAnimationFrame(() => export_csv());
  };

  /** drops a side once it is finished or cleared. a date half-way through
   *  being typed is only judged on Export, so this adds none */
  const recheck = () => {
    if (!dates.current || unfinished.length === 0) return;
    const now = typed_dates(dates.current);
    const left = unfinished.filter((side) =>
      now.some((d) => d.side === side && d.unfinished)
    );
    if (left.length < unfinished.length) set_unfinished(left);
  };

  async function export_csv() {
    if (exporting || !dates.current) return;
    set_outcome(undefined);
    const typed = typed_dates(dates.current);
    const [from, to] = typed;
    const part_typed = typed.filter((d) => d.unfinished);
    set_checked(true);
    set_unfinished(part_typed.map((d) => d.side));
    if (date_error([], from.value, to.value) || part_typed.length > 0) {
      const at = part_typed[0]?.unfinished ?? to.first;
      // a date segment's own `focus()` can be dropped while focus is on
      // Export: see `guard_segment_focus`
      if (at && fine_pointer()) HTMLElement.prototype.focus.call(at);
      return;
    }

    const url = new URL(href, window.location.href);
    if (from.value) url.searchParams.set("date_start", from.value);
    if (to.value) url.searchParams.set("date_end", to.value);
    request.current = new AbortController();
    const { signal } = request.current;
    set_exporting(true);
    try {
      // a signed-out answer is a page and a cut-off one is broken json: both
      // throw here, before there is a file to save
      const { items } = await json_ok<{ items: object[] }>(
        await fetch(url, { signal })
      );
      if (signal.aborted) return;
      if (items.length > 0) {
        save_csv(filename, headers, items);
        return on_close();
      }
      set_outcome("none");
    } catch (err) {
      if (signal.aborted) return;
      report_error(err);
      set_outcome("failed");
    }
    set_exporting(false);
  }

  const cancel = () => {
    request.current?.abort();
    on_close();
  };

  return (
    <Modal
      open={open}
      onClose={on_close}
      size="panel"
      busy={exporting}
      initialFocusEl={() =>
        fine_pointer() && dates.current
          ? typed_dates(dates.current)[0].first
          : title.current
      }
      returnFocusFallback={return_focus}
      // stacked and centred, the buttons move down as a message comes in, and
      // Cancel would land where Export was just pressed: the dialog rises too
      classes={`bg-popover rounded-card p-6 ${error || outcome ? "max-sm:[--ds-view-lift:0.27]" : ""}`}
    >
      <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
        <h2 ref={title} tabIndex={-1} className="text-lg font-bold">
          Export CSV
        </h2>
        {statuses.length > 0 && (
          <DescriptionList
            columns={2}
            classes="*:col-span-full"
            items={[
              {
                term: "Status",
                value: (
                  <span className="flex flex-wrap gap-x-2.5 gap-y-1">
                    {statuses.map((x) => (
                      <span key={x}>{x}</span>
                    ))}
                  </span>
                ),
              },
            ]}
          />
        )}
        {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- hears the keys of the date segments inside */}
        <div
          ref={dates}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || !is_segment(e.target)) return;
            e.preventDefault();
            on_enter(e.target);
          }}
          onKeyUp={recheck}
        >
          <DateRangeField
            label="Date range"
            hint="Leave empty for all dates"
            start={start}
            end={end}
            on_change={(start, end) => {
              set_range({ start, end });
              set_outcome((x) => (x === "none" ? undefined : x));
              recheck();
            }}
            // a year can be exported before it ends
            max_today={false}
            disabled={exporting}
            error={error}
          />
        </div>
      </div>
      {/* the date field shows its error but does not announce it */}
      <p role="status" className="sr-only">
        {error}
      </p>
      <BlockNote
        id={failed_id}
        tone="error"
        error_help="Please try again later."
        classes="not-empty:mbs-8"
      >
        {outcome === "failed" && "We couldn't export the CSV."}
      </BlockNote>
      <p
        id={none_id}
        role="status"
        className="text-sm text-gray-12 not-empty:mbs-8"
      >
        {outcome === "none" &&
          (statuses.length === 0 && (start || end)
            ? "No donations in these dates"
            : "No donations to export")}
      </p>
      <ModalFoot>
        <Button variant="secondary" onClick={cancel}>
          Cancel
        </Button>
        <Button
          ref={export_button}
          variant="primary"
          classes="sm:min-w-39"
          is_loading={exporting}
          loading_text="Exporting…"
          aria-describedby={`${failed_id} ${none_id}`}
          onClick={export_csv}
        >
          Export
        </Button>
      </ModalFoot>
    </Modal>
  );
}
