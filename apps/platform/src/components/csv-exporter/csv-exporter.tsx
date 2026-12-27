import { ArrowDownToLine } from "lucide-react";
import { useRef, useState } from "react";
import type { IHeader } from "./csv";
import { ExportDialog } from "./export-dialog";

interface ICsvExporterProps {
  /** answers `{ items }`, every row the file holds, within the `date_start`
   *  and `date_end` it is sent (each `YYYY-MM-DD`, left out while empty) */
  href: string;
  headers: IHeader[];
  filename: string;
  classes?: string;
  /** labels of the statuses `href` narrows the file to; empty for no filter */
  statuses?: string[];
}

/** a button that asks for a date range, then saves the rows in it as a csv */
export function CsvExporter({ classes = "", ...dialog }: ICsvExporterProps) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, set_open] = useState(false);
  const [opened, set_opened] = useState(0);

  return (
    <>
      <button
        ref={button}
        type="button"
        onClick={() => {
          set_opened((n) => n + 1);
          set_open(true);
        }}
        className={`flex gap-1 items-center btn btn-secondary ${classes}`}
      >
        <ArrowDownToLine className="icon-sm" />
        Export CSV
      </button>
      <ExportDialog
        {...dialog}
        // each opening starts with empty dates and no message
        key={opened}
        open={open}
        on_close={() => set_open(false)}
        // a press gives a button no focus in safari
        return_focus={() => button.current}
      />
    </>
  );
}
