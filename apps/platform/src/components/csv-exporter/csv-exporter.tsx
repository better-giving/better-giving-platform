import { show_toast } from "@better-giving/ui";
import { type ReactNode, useState } from "react";
import { report_error } from "@/errors/report";
import { json_ok } from "@/helpers/https";

interface IHeader {
  key: string;
  label: string;
}

interface ICsvExporterProps {
  /** answers `{ items }`, every row the file holds */
  href: string;
  headers: IHeader[];
  filename?: string;
  classes?: string;
  /** the button's accessible name; `children` are the visual (an icon) */
  label: string;
  children: ReactNode;
}

// a spreadsheet evaluates a cell starting with one of these as a formula
const FORMULA_LEAD = /^[=+\-@\t\r\n]/;

export function escape_cell(value: unknown): string {
  const raw = value == null ? "" : String(value);
  // strings only: a negative number must stay a number, not become text
  const str =
    typeof value === "string" && FORMULA_LEAD.test(raw) ? `'${raw}` : raw;
  if (/[,"\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function to_csv(headers: IHeader[], data: readonly object[]): string {
  const header_row = headers.map((h) => escape_cell(h.label)).join(",");
  const rows = data.map((row) =>
    headers
      .map((h) => escape_cell((row as Record<string, unknown>)[h.key]))
      .join(",")
  );
  return `\uFEFF${[header_row, ...rows].join("\n")}`;
}

export function CsvExporter({
  href,
  headers,
  filename = "export.csv",
  classes,
  label,
  children,
}: ICsvExporterProps) {
  const [busy, set_busy] = useState(false);

  async function handle_click() {
    if (busy) return;
    set_busy(true);
    try {
      // a signed-out answer is a page and a cut-off one is broken json: both
      // throw here, before there is a file to save
      const { items } = await json_ok<{ items: object[] }>(await fetch(href));
      const csv = to_csv(headers, items);
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      report_error(err);
      show_toast({
        type: "error",
        message: "We couldn't export the CSV. Please try again later.",
      });
    } finally {
      set_busy(false);
    }
  }

  return (
    <button
      type="button"
      aria-label={label}
      // disabled would blur the button
      aria-busy={busy || undefined}
      aria-disabled={busy || undefined}
      onClick={handle_click}
      className={`flex gap-1 items-center ${classes ?? ""}`}
    >
      {children}
    </button>
  );
}
