import {
  DateInput,
  type DateInputDateValue as DateValue,
} from "@ark-ui/react/date-input";
import { parseDate } from "@ark-ui/react/date-picker";
import { type ReactNode, useEffect, useId, useRef } from "react";
import { guard_segment_focus } from "../helpers/guard-segment-focus";
import { use_viewer_today } from "../helpers/use-viewer-today";

interface IDateField {
  value: string;
  onChange: (v: string) => void;
  name?: string;
  label?: string;
  /** help text under the label, tightly paired above the control */
  sub?: ReactNode;
  error?: string;
  minToday?: boolean;
  maxToday?: boolean;
  required?: boolean;
  classes?: string;
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const to_dv = (s: string) => (ISO.test(s) ? [parseDate(s)] : []);
export function DateField({
  value,
  onChange,
  name,
  label = "Date",
  sub,
  error,
  minToday,
  maxToday,
  required,
  classes = "",
}: IDateField) {
  const min_today = use_viewer_today("min");
  const max_today = use_viewer_today("max");
  const root = useRef<HTMLDivElement>(null);
  const uid = useId();
  const sub_id = `${uid}sub`;
  const err_id = `${uid}err`;
  const has_sub = typeof sub === "string" ? sub.trim() !== "" : !!sub;
  const described =
    [has_sub ? sub_id : undefined, error ? err_id : undefined]
      .filter(Boolean)
      .join(" ") || undefined;

  useEffect(() => {
    const el = root.current;
    return el ? guard_segment_focus(el) : undefined;
  }, []);
  return (
    <DateInput.Root
      ref={root}
      selectionMode="single"
      value={to_dv(value)}
      min={minToday ? parseDate(min_today) : undefined}
      max={maxToday ? parseDate(max_today) : undefined}
      onValueChange={({ value }) => onChange(value[0]?.toString() ?? "")}
      className={classes}
    >
      <DateInput.Label
        className={`label ${has_sub ? "" : "mb-1"}`}
        data-required={required || undefined}
      >
        {label}
      </DateInput.Label>
      {has_sub ? (
        typeof sub === "string" ? (
          <p id={sub_id} className="text-gray-11 text-xs mb-2 break-words">
            {sub}
          </p>
        ) : (
          <div id={sub_id}>{sub}</div>
        )
      ) : null}
      <DateInput.Control className="flex items-center gap-2">
        <DateInput.SegmentGroup
          index={0}
          aria-describedby={described}
          aria-invalid={error ? true : undefined}
          aria-required={required || undefined}
          className="flex-1 min-w-0 flex items-center gap-0.5 px-2.5 py-2.5 rounded border border-input hover:border-input-hover bg-surface text-sm text-gray-12 data-invalid:border-destructive focus-within:outline-2 focus-within:outline-ring focus-within:outline-offset-2"
          data-invalid={error ? true : undefined}
        >
          <DateInput.SegmentContext>
            {(seg: DateValue | unknown) => (
              <DateInput.Segment
                segment={seg as any}
                className="px-0.5 rounded focus-visible:outline-none focus-visible:bg-primary focus-visible:text-primary-fg data-placeholder:not-focus-visible:text-gray-11 figures"
              />
            )}
          </DateInput.SegmentContext>
        </DateInput.SegmentGroup>
      </DateInput.Control>
      <DateInput.HiddenInput index={0} name={name} />
      <p id={err_id} className="field-err mt-1 empty:hidden">
        {error}
      </p>
    </DateInput.Root>
  );
}
