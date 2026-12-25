import {
  createDateInputController,
  DateInput,
  type DateInputController,
  DateInputSegment,
  type DateInputSegmentData,
} from "@ui-sdk/react/date-input";
import { useEffect, useRef, useState } from "react";

interface Bounds {
  /** ISO, the earliest date the control keeps */
  min?: string;
  /** ISO, the latest date the control keeps */
  max?: string;
}

interface Props extends Bounds {
  /** ISO `YYYY-MM-DD`, or `""` for no date */
  value: string;
  /** the date the segments show, held to the bounds: ISO once every segment
   * holds a whole value, `""` while any is empty or part-typed */
  on_change: (value: string) => void;
  /** names the group of segments, by text or by an element's id */
  label?: string;
  labelled_by?: string;
  /** the first segment's id, for a `<label for>` */
  first_id?: string;
  described_by?: string;
  invalid: boolean;
  required?: boolean;
  /** the hidden input's name */
  name?: string;
  /** must be unique on the page: names the form that isn't there */
  id: string;
}

/** a whole year starts with 1 to 9. "27" becomes 0027 when focus leaves it:
 * that is a part-typed year, not the year 27 */
const ISO = /^[1-9]\d{3}-\d{2}-\d{2}$/;

/** the reason given for a value the app sets: UI SDK fires no input event for
 * a reset */
const SET = { reason: "reset" } as const;

const PARTS: Record<string, { name: string; placeholder: string }> = {
  month: { name: "Month", placeholder: "mm" },
  day: { name: "Day", placeholder: "dd" },
  year: { name: "Year", placeholder: "yyyy" },
};

/** ISO dates sort as text */
const hold = (iso: string, { min, max }: Bounds) =>
  !ISO.test(iso) ? "" : min && iso < min ? min : max && iso > max ? max : iso;

/** what the segments show. UI SDK's own value stays the last whole date while
 * a digit waits for the next one ("1" of a month that may be 11), so this
 * reads the segments instead */
const shown_in = (segments: readonly DateInputSegmentData[]) => {
  const text = (type: string) =>
    segments.find((s) => s.type === type)?.text ?? "";
  const iso = `${text("year")}-${text("month")}-${text("day")}`;
  return ISO.test(iso) ? iso : "";
};

/** laid over the segment's own text, which gives it its width. the filled
 * block marks the segment in focus, so the caret and the selection are not
 * drawn. */
const segment_input =
  "absolute inset-0 w-full border-0 bg-transparent px-0.5 py-0 outline-hidden caret-transparent placeholder:text-gray-11 focus-visible:placeholder:text-primary-fg selection:bg-transparent selection:text-inherit";

/** one date typed into month, day and year segments, in the field's box. what
 * `DateField` and each side of `DateRangeField` draw. */
export function DateSegments(props: Props) {
  const [controller] = useState(createDateInputController);
  const [initial] = useState(() => hold(props.value, props) || undefined);
  return (
    // `form` names a form that does not exist, so no form owns the segments: a
    // part-typed date would block its submit with the browser's own message,
    // and a reset would put back a date the app no longer holds. the bounds
    // stay out for the same reason, UI SDK only marks a date past them.
    <DateInput
      controller={controller}
      defaultValue={initial}
      locale="en-US"
      form={`${props.id}none`}
      aria-label={props.label}
      aria-labelledby={props.labelled_by}
      className="flex-1 min-w-0"
    >
      {({ segments }) => (
        <Segments {...props} segments={segments} controller={controller} />
      )}
    </DateInput>
  );
}

function Segments({
  segments,
  controller,
  ...p
}: Props & {
  segments: readonly DateInputSegmentData[];
  controller: DateInputController;
}) {
  const shown = shown_in(segments);
  const held = hold(shown, p);

  // the last `value` seen, and the last date that passed either way. a
  // `value` that is neither was set by the app
  const seen = useRef(p.value);
  const passed = useRef(hold(p.value, p));
  const focused = useRef(false);

  // a date past a bound is reported held to it at once, but the segments move
  // only when focus leaves: a date on its way to a good one may pass a bad one
  const settle = () => {
    if (held !== shown) controller.setValue(held, SET);
  };

  useEffect(() => {
    if (p.value !== seen.current) {
      seen.current = p.value;
      if (p.value === passed.current) return;
      passed.current = hold(p.value, p);
      if (!(passed.current && controller.setValue(passed.current, SET)))
        controller.clear(SET);
      return;
    }
    if (held !== passed.current) {
      passed.current = held;
      p.on_change(held);
    }
    if (!focused.current) settle();
  });

  return (
    <>
      <div
        // a date reads left to right on a right-to-left page too
        dir="ltr"
        data-invalid={p.invalid || undefined}
        onFocus={() => {
          focused.current = true;
        }}
        onBlur={(ev) => {
          if (ev.currentTarget.contains(ev.relatedTarget)) return;
          focused.current = false;
          settle();
        }}
        className="flex items-center gap-0.5 px-2.5 py-2.5 rounded border border-input hover:border-input-hover bg-surface text-sm text-gray-12 data-invalid:border-destructive focus-within:outline-2 focus-within:outline-ring focus-within:outline-offset-2"
      >
        {segments.map((s) => {
          const part = PARTS[s.type];
          if (!s.editable || !part) {
            return <DateInputSegment key={s.key} segment={s} />;
          }
          return (
            <DateInputSegment
              key={s.key}
              segment={s}
              id={s === segments[0] ? p.first_id : undefined}
              aria-label={part.name}
              // false, not left out: UI SDK holds a part-typed date invalid
              // for the form, and a browser would read that out
              aria-invalid={p.invalid}
              aria-describedby={p.described_by}
              aria-required={p.required || undefined}
              enterKeyHint="next"
              className={segment_input}
              render={(input) => (
                <span className="relative rounded px-0.5 figures has-focus-visible:bg-primary has-focus-visible:text-primary-fg">
                  <span className="invisible">
                    {s.text || part.placeholder}
                  </span>
                  <input
                    {...input}
                    placeholder={part.placeholder}
                    // see `form/fieldset-controls.test.tsx`: its own `disabled`
                    // lags behind the fieldset's, and focus sent here would be
                    // lost
                    disabled={undefined}
                    // the browser's own invalid look would mark a part-typed date
                    data-manual-invalid=""
                  />
                </span>
              )}
            />
          );
        })}
      </div>
      <input type="hidden" name={p.name} value={held} />
    </>
  );
}
