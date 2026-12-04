import {
  DateInput,
  type DateInputDateValue,
  useDateInput,
} from "@ark-ui/react/date-input";
import { parseDate } from "@ark-ui/react/date-picker";
import { useEffect, useId, useRef, useState } from "react";
import { guard_segment_focus } from "../helpers/guard-segment-focus";
import { use_viewer_today } from "../helpers/use-viewer-today";

type Props = {
  /** names the group of segments, drawn above the control. */
  label: string;
  /** help under the label ("Today or later."); each segment is described by
   *  it. */
  hint?: string;
  /** ISO `YYYY-MM-DD`, or `""` for no date. */
  value: string;
  /** the date the field shows, in the same shape: ISO once every segment
   *  holds a whole value, `""` while any is empty or part-typed. */
  on_change: (value: string) => void;
  /** the hidden input's name: the field submits `value` with its form. */
  name?: string;
  /** ISO, the earliest date that is valid. */
  min?: string;
  /** ISO, the latest date that is valid. */
  max?: string;
  /** today or later, today from the viewer's own clock; wins over `min`. */
  min_today?: boolean;
  /** today or earlier, today from the viewer's own clock; wins over `max`. */
  max_today?: boolean;
  /** `true` draws the label's star, `false` its "(optional)". */
  required?: boolean;
  disabled?: boolean;
  read_only?: boolean;
  /** the message under the control: the edge turns destructive and each
   *  segment is `aria-invalid`. the app writes it. */
  error?: string;
  /** appended last, on the field's root. */
  classes?: string;
};

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const to_dv = (s: string): DateInputDateValue[] => {
  if (!ISO.test(s)) return [];
  try {
    return [parseDate(s)];
  } catch {
    return [];
  }
};
/** zag's own hash of its value: its segments re-sync to a set value only when
 *  this changes */
const hash_of = (v: DateInputDateValue[]) =>
  v.map((d) => d?.toString() ?? "").join(",");

/** full literal class strings, never composed: tailwind v4 is a jit over
 *  source text. the control is the field edge (`.field-input-container`) as a
 *  row with the input's own padding. that rule's hover and states key off an
 *  `<input>` inside, and the segments are spans, so they are restated here off
 *  the data attributes Ark puts on the control: the utility layer outranks the
 *  container's hover. */
const control =
  "field-input-container flex min-block-(--field-size) items-center-safe p-2.5 data-invalid:border-destructive data-readonly:not-data-invalid:border-input data-readonly:bg-gray-3 data-readonly:text-gray-11 data-disabled:pointer-events-none data-disabled:bg-gray-3 data-disabled:text-gray-11 has-[[role=spinbutton]:focus-visible]:outline-2 has-[[role=spinbutton]:focus-visible]:outline-offset-2 has-[[role=spinbutton]:focus-visible]:outline-ring";
/** a literal is the locale's separator; an empty segment shows its
 *  placeholder in gray-11 until it holds focus. the ring is the control's, so
 *  the segment draws none of its own. the first segment's -ms-0.5 takes back
 *  its 2px padding so the date starts 10px in. */
const segment =
  "rounded px-0.5 first:-ms-0.5 tabular-nums outline-hidden data-[type=literal]:px-0 data-[type=literal]:text-gray-11 data-placeholder-shown:not-focus-visible:text-gray-11 focus-visible:bg-secondary-active focus-visible:text-gray-12";

/** a date typed into month, day and year segments, in the field anatomy. no
 *  calendar popup. */
export function DateField(props: Props) {
  // a new field each time the app sets the date zag already holds under
  // segments an edit has left showing something else: zag re-syncs them only
  // when its value changes, and a partial edit commits none
  const [mount, set_mount] = useState(0);
  return <Field key={mount} {...props} stale={() => set_mount((m) => m + 1)} />;
}

function Field({
  label,
  hint,
  value,
  on_change,
  name,
  min,
  max,
  min_today,
  max_today,
  required,
  disabled,
  read_only,
  error,
  classes = "",
  stale,
}: Props & { stale: () => void }) {
  const uid = useId();
  const hint_id = `${uid}hint`;
  const error_id = `${uid}error`;
  const today_min = use_viewer_today("min");
  const today_max = use_viewer_today("max");
  const lo = min_today ? today_min : min;
  const hi = max_today ? today_max : max;

  // the bounds are not handed to Ark, which would clamp a date outside them:
  // a stored date that today has moved past would show, and submit, as a date
  // the app never set. a date outside the bounds shows as it is, invalid.
  const api = useDateInput({
    selectionMode: "single",
    shouldForceLeadingZeros: true,
    defaultValue: to_dv(value),
    disabled,
    readOnly: read_only,
  });

  // the committed date counts only while every segment shows a whole value: a
  // cleared segment is a placeholder, and digits typed and not yet taken
  // ("1" of a month that may be 11) are shorter than the padded value
  const committed = api.value[0];
  const editable = api.getSegments().filter((s) => s.isEditable);
  const whole = editable.every(
    (s) => !s.isPlaceholder && s.text.length >= s.placeholder.length
  );
  const shown =
    committed && editable.length > 0 && whole ? committed.toString() : "";
  const outside = !!shown && ((!!lo && shown < lo) || (!!hi && shown > hi));
  const invalid = !!error || outside;

  // what the field last told the app, or was last told by it. zag syncs the
  // segments to a new value a render after the value itself, and in between
  // the field reads as partly typed, so the date is read once it settles, a
  // frame on
  const reported = useRef(value);
  // set once this field is replaced for a date the app set: what it still
  // shows is the edit the app overrode, never to be reported
  const replaced = useRef(false);
  const latest = useRef({ shown, on_change });
  latest.current = { shown, on_change };
  const flush = useRef(() => {
    const { shown: now, on_change: report } = latest.current;
    if (replaced.current || now === reported.current) return;
    reported.current = now;
    report(now);
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new shown date is what re-arms the frame, and the flush reads it from the ref
  useEffect(() => {
    const frame = requestAnimationFrame(flush.current);
    return () => cancelAnimationFrame(frame);
  }, [shown]);
  // an edit is never lost to the frame: a report still waiting goes out when
  // focus leaves the field or the field unmounts
  useEffect(() => {
    const send = flush.current;
    return () => send();
  }, []);
  // a value from the app that the field did not report: the app set it. a
  // `""` equal to the last report is not one: it is what the app holds while
  // the user is part way through a date, and clearing it would take their
  // digits
  useEffect(() => {
    if (value === reported.current) return;
    reported.current = value;
    const next = to_dv(value);
    if (!next.length) api.clearValue();
    else if (hash_of(api.value) !== hash_of(next)) api.setValue(next);
    else if (shown !== value) {
      replaced.current = true;
      stale();
    }
  }, [value, api, shown, stale]);

  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = root.current;
    return el ? guard_segment_focus(el) : undefined;
  }, []);

  const described =
    [hint ? hint_id : undefined, error ? error_id : undefined]
      .filter(Boolean)
      .join(" ") || undefined;

  return (
    <DateInput.RootProvider
      value={api}
      ref={root}
      onBlur={() => flush.current()}
      className={`min-inline-0 ${classes}`}
    >
      <DateInput.Label
        data-required={required}
        className={`label ${hint ? "" : "mbe-1"}`}
      >
        {label}
      </DateInput.Label>
      {hint ? (
        <p id={hint_id} className="text-gray-11 text-sm mbe-2 break-words">
          {hint}
        </p>
      ) : null}
      <DateInput.Control
        className={control}
        data-invalid={invalid || undefined}
      >
        <DateInput.SegmentGroup
          index={0}
          className="flex min-inline-0 items-center-safe"
        >
          <DateInput.SegmentContext>
            {(seg) => (
              <DateInput.Segment
                segment={seg}
                className={segment}
                {...(seg.isEditable && {
                  "aria-invalid": invalid || undefined,
                  "aria-describedby": described,
                  "aria-required": required || undefined,
                })}
              />
            )}
          </DateInput.SegmentContext>
        </DateInput.SegmentGroup>
      </DateInput.Control>
      {error ? (
        <p id={error_id} className="field-err mbs-1">
          {error}
        </p>
      ) : null}
      <DateInput.HiddenInput name={name} value={shown} />
    </DateInput.RootProvider>
  );
}
