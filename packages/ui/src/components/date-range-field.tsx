import { useEffect, useId, useRef } from "react";
import { DateSegments } from "./date-segments";
import { useViewerToday } from "./use-viewer-today";

interface IDateRangeField {
  startValue: string;
  endValue: string;
  onChange: (start: string, end: string) => void;
  startName?: string;
  endName?: string;
  label?: string;
  error?: string;
  maxToday?: boolean;
  classes?: string;
}

export function DateRangeField({
  startValue,
  endValue,
  onChange,
  startName = "start_date",
  endName = "end_date",
  label = "Date",
  error,
  maxToday = true,
  classes = "",
}: IDateRangeField) {
  const viewer_today = useViewerToday("max");
  const uid = useId();
  const label_id = `${uid}label`;
  const err_id = `${uid}err`;

  // each side reports alone. both can in one pass, as when a day rolls over,
  // so the second must carry the first's new date, not the prop's old one
  const pair = useRef([startValue, endValue] as const);
  useEffect(() => {
    pair.current = [startValue, endValue];
  });
  const report = (start: string, end: string) => {
    pair.current = [start, end];
    onChange(start, end);
  };

  const side = {
    max: maxToday ? viewer_today : undefined,
    invalid: !!error,
    described_by: error ? err_id : undefined,
  };

  return (
    <div role="group" aria-labelledby={label_id} className={classes}>
      <span id={label_id} className="label mb-1">
        {label}
      </span>
      <div className="flex items-center gap-2">
        <DateSegments
          {...side}
          id={`${uid}start`}
          label="Start"
          name={startName}
          value={startValue}
          on_change={(v) => report(v, pair.current[1])}
        />
        <span className="text-gray-11 text-sm" aria-hidden="true">
          →
        </span>
        <DateSegments
          {...side}
          id={`${uid}end`}
          label="End"
          name={endName}
          value={endValue}
          on_change={(v) => report(pair.current[0], v)}
        />
      </div>

      <p id={err_id} className="field-err mt-1 empty:hidden">
        {error}
      </p>
    </div>
  );
}
