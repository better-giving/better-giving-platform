import { type ReactNode, useId } from "react";
import { DateSegments } from "./date-segments";
import { useViewerToday } from "./use-viewer-today";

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
  const min_today = useViewerToday("min");
  const max_today = useViewerToday("max");
  const uid = useId();
  const label_id = `${uid}label`;
  const first_id = `${uid}first`;
  const sub_id = `${uid}sub`;
  const err_id = `${uid}err`;
  const has_sub = typeof sub === "string" ? sub.trim() !== "" : !!sub;
  const described =
    [has_sub ? sub_id : undefined, error ? err_id : undefined]
      .filter(Boolean)
      .join(" ") || undefined;

  return (
    <div className={classes}>
      <label
        id={label_id}
        htmlFor={first_id}
        className={`label ${has_sub ? "" : "mb-1"}`}
        data-required={required || undefined}
      >
        {label}
      </label>
      {has_sub ? (
        typeof sub === "string" ? (
          <p id={sub_id} className="text-gray-11 text-xs mb-2 break-words">
            {sub}
          </p>
        ) : (
          <div id={sub_id}>{sub}</div>
        )
      ) : null}
      <DateSegments
        id={uid}
        value={value}
        on_change={onChange}
        min={minToday ? min_today : undefined}
        max={maxToday ? max_today : undefined}
        labelled_by={label_id}
        first_id={first_id}
        described_by={described}
        invalid={!!error}
        required={required}
        name={name}
      />
      <p id={err_id} className="field-err mt-1 empty:hidden">
        {error}
      </p>
    </div>
  );
}
