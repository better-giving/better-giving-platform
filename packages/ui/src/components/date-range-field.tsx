import {
  DateInput,
  type DateInputDateValue,
  useDateInput,
} from "@ark-ui/react/date-input";
import {
  DatePicker,
  type DatePickerValueChangeDetails,
  parseDate,
  useDatePicker,
} from "@ark-ui/react/date-picker";
import { Portal } from "@ark-ui/react/portal";
import { Calendar, ChevronLeft, ChevronRight } from "lucide-react";
import {
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { guard_segment_focus } from "../helpers/guard-segment-focus";
import { use_theme_host } from "../helpers/theme-host";
import { use_viewer_today } from "../helpers/use-viewer-today";
import { BareIconButton } from "./bare-icon-button";
import { popup_anim } from "./popup";

type Props = {
  /** names the field's group, drawn above the box. */
  label: string;
  /** help under the label ("Up to today."); the group is described by it. */
  hint?: string;
  /** ISO `YYYY-MM-DD`, or `""` for no start date. */
  start: string;
  /** ISO `YYYY-MM-DD`, or `""` for no end date. */
  end: string;
  /** both dates, each ISO once every one of its segments holds a whole value,
   *  `""` while any is empty or part-typed. a pick in the calendar arrives the
   *  same way. */
  on_change: (start: string, end: string) => void;
  /** the start's hidden input name. */
  start_name?: string;
  /** the end's hidden input name. */
  end_name?: string;
  /** names the start's segment group for assistive tech. */
  start_label?: string;
  /** names the end's segment group for assistive tech. */
  end_label?: string;
  /** both dates today or later, today from the viewer's own clock; earlier
   *  days in the calendar are not pickable. */
  min_today?: boolean;
  /** both dates today or earlier, today from the viewer's own clock; later
   *  days in the calendar are not pickable. */
  max_today?: boolean;
  disabled?: boolean;
  /** the one message under the box: its edge turns destructive. the app
   *  writes it. */
  error?: string;
  /** appended last, on the field's root. */
  classes?: string;
};

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const to_dv = (s: string): DateInputDateValue | undefined => {
  if (!ISO.test(s)) return undefined;
  try {
    return parseDate(s);
  } catch {
    return undefined;
  }
};
/** a hole, not `undefined`, where a date is missing: zag maps over the value
 *  and would read a date off an `undefined` slot, and a map skips a hole */
const to_pair = (start: string, end: string): DateInputDateValue[] => {
  const pair: DateInputDateValue[] = [];
  const s = to_dv(start);
  const e = to_dv(end);
  if (s) pair[0] = s;
  if (e) pair[1] = e;
  return pair;
};
/** zag's own hash of its value: its segments re-sync to a set value only when
 *  this changes */
const hash_of = (v: DateInputDateValue[]) =>
  v.map((d) => d?.toString() ?? "").join(",");

/** two months side by side from 40rem (640px) of viewport, one below it */
const WIDE = "(width >= 40rem)";
const watch_wide = (on_change: () => void) => {
  const q = window.matchMedia(WIDE);
  q.addEventListener("change", on_change);
  return () => q.removeEventListener("change", on_change);
};
const use_wide = () =>
  useSyncExternalStore(
    watch_wide,
    () => window.matchMedia(WIDE).matches,
    () => true
  );

/** full literal class strings, never composed: tailwind v4 is a jit over
 *  source text. the box is the field edge (`.field-input-container`) as a row
 *  with the input's own padding; that rule's hover reads an `<input>` inside
 *  and finds none, so it holds, and its states are restated off the data
 *  attributes. the ring is the box's while a segment holds focus or the
 *  calendar is open. */
const box =
  "field-input-container flex min-block-(--field-size) items-center-safe gap-2 p-2.5 data-invalid:border-destructive data-disabled:pointer-events-none data-disabled:bg-gray-3 data-disabled:text-gray-11 has-[[role=spinbutton]:focus-visible]:outline-2 has-[[role=spinbutton]:focus-visible]:outline-offset-2 has-[[role=spinbutton]:focus-visible]:outline-ring has-aria-expanded:outline-2 has-aria-expanded:outline-offset-2 has-aria-expanded:outline-ring";
/** the two segment groups and the dash; it shrinks before the trigger does */
const dates = "flex min-inline-0 flex-wrap items-center-safe gap-x-2";
/** each segment's 2px padding holds its tint; the start's first segment takes
 *  its padding back so the start begins 10px in, and the dash sits 10px from
 *  both dates */
const segment =
  "rounded px-0.5 tabular-nums outline-hidden data-[type=literal]:px-0 data-[type=literal]:text-gray-11 data-placeholder-shown:not-focus-visible:text-gray-11 focus-visible:bg-secondary-active focus-visible:text-gray-12";
const start_segment = `${segment} first:-ms-0.5`;
/** the floating layer of the combobox and multi-select popups, at 12px in */
const popup = `${popup_anim} rounded-card border border-hairline bg-popover p-3 text-sm text-gray-12 shadow-floating outline-hidden`;
/** a month's prev, title and next, 36px tall; a month without one of the two
 *  keeps its column empty */
const month_head =
  "grid block-9 grid-cols-[1.5rem_1fr_1.5rem] items-center-safe";
/** 36px cells, or the popup's width in seven on a phone, 40px tall */
const table = "inline-full table-fixed border-collapse sm:inline-auto";
const weekday = "block-8 p-0 text-xs font-normal text-gray-11 sm:inline-9";
/** the band runs between the two ends, from each end's middle; the outside
 *  days of a month are blank. forced colors paint over a fill: the band is
 *  Highlight, as the ends are */
const cell =
  "relative p-0 before:absolute before:inset-0 before:hidden before:bg-accent-4 has-data-in-range:before:block has-data-range-start:before:start-1/2 has-data-range-end:before:end-1/2 has-data-outside-range:invisible forced-colors:before:forced-color-adjust-none forced-colors:before:bg-[Highlight]";
/** each end is solid --primary with --primary-fg ink; today wears a gray-8
 *  ring; a pressed day takes gray-5, as a ghost button does, and a pressed
 *  end --primary-hover (a role with no color utility); a day past a bound is
 *  gray-11 at 60% and takes no press. forced colors drop the fills and the
 *  ring (a box shadow): the ends and the band's days take Highlight with
 *  HighlightText, and today a border, which leaves the outline to focus */
const day =
  "relative grid block-10 inline-full cursor-pointer place-items-center-safe rounded tabular-nums outline-hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring data-today:inset-ring data-today:inset-ring-gray-8 data-selected:bg-primary data-selected:text-primary-fg active:not-data-disabled:bg-gray-5 active:not-data-disabled:data-selected:bg-(--primary-hover) data-disabled:cursor-default data-disabled:text-gray-11 data-disabled:opacity-60 sm:block-9 sm:inline-9 forced-colors:data-in-range:forced-color-adjust-none forced-colors:data-in-range:text-[HighlightText] forced-colors:data-selected:forced-color-adjust-none forced-colors:data-selected:bg-[Highlight] forced-colors:data-selected:text-[HighlightText] forced-colors:data-today:border forced-colors:data-today:border-[CanvasText]";

/** a start and an end date in one box, each typed into month, day and year
 *  segments, with a range calendar behind the box's calendar button */
export function DateRangeField(props: Props) {
  // a new field each time the app sets the pair zag already holds under
  // segments an edit has left showing something else (see date-field)
  const [mount, set_mount] = useState(0);
  return <Field key={mount} {...props} stale={() => set_mount((m) => m + 1)} />;
}

function Field({
  label,
  hint,
  start,
  end,
  on_change,
  start_name = "start_date",
  end_name = "end_date",
  start_label = "Start date",
  end_label = "End date",
  min_today,
  max_today = true,
  disabled,
  error,
  classes = "",
  stale,
}: Props & { stale: () => void }) {
  const uid = useId();
  const hint_id = `${uid}hint`;
  const error_id = `${uid}error`;
  const today_min = use_viewer_today("min");
  const today_max = use_viewer_today("max");
  const lo = min_today ? today_min : undefined;
  const hi = max_today ? today_max : undefined;

  // no bounds go to Ark's date input, which would clamp a date outside them:
  // a date outside them shows as it is, invalid, as in date-field
  const api = useDateInput({
    selectionMode: "range",
    shouldForceLeadingZeros: true,
    defaultValue: to_pair(start, end),
    disabled,
  });

  // each date is read off its own segments, whole only while every segment
  // holds a value and shows it whole (a 0 typed into an empty one shows but
  // sets no value), so a partly typed or cleared date reads as empty whatever
  // zag still holds committed for it
  const date_of = (index: number) => {
    const segs = api.getSegments({ index }).filter((s) => s.isEditable);
    const whole =
      segs.length > 0 &&
      segs.every((s) => s.value && s.text.length >= s.placeholder.length);
    if (!whole) return "";
    const part = (type: string) =>
      segs.find((s) => s.type === type)?.value ?? 0;
    // a segment's value is the number typed or stepped to: April's day can
    // hold 31 while the field draws 30. `set` pulls each part into range as
    // zag does to draw it. the text drawn is no source for the date: its
    // digits and its calendar are the locale's
    return parseDate("2000-01-01")
      .set({ year: part("year"), month: part("month"), day: part("day") })
      .toString();
  };
  const shown = [date_of(0), date_of(1)] as const;
  const outside = shown.map(
    (d) => !!d && ((!!lo && d < lo) || (!!hi && d > hi))
  );
  const invalid = outside.map((o) => !!error || o);

  // the calendar is a second machine: Ark's date picker does not drive a date
  // input, so it shows the whole dates the segments show, and a pick is set
  // on the segments, which report it as a typed date is reported
  const [open, set_open] = useState(false);
  const refocus = useRef(false);
  const theme = use_theme_host(open);
  const wide = use_wide();
  // zag's value has no hole: an end alone would sit in the start's slot and
  // the first pick would write over it. so an end with no start is no mark.
  // with one date alone, either one, it is kept and the first pick is put
  // beside it, the earlier of the two first, as zag orders a range
  const lone_end = shown[0] ? undefined : to_dv(shown[1]);
  const lone_start = shown[1] ? undefined : to_dv(shown[0]);
  const kept = lone_end ?? lone_start;
  const marks = lone_end ? [] : shown.map(to_dv).filter((d) => d !== undefined);
  // what a reader hears as picked: the marks and the days between two of
  // them. zag also calls the days it previews to the pointer selected
  const [first_mark, last_mark] = [...marks].sort((a, b) => a.compare(b));
  const picked = (d: DateInputDateValue) =>
    marks.length === 2
      ? d.compare(first_mark) >= 0 && d.compare(last_mark) <= 0
      : marks.some((m) => m.compare(d) === 0);
  const picker = useDatePicker({
    selectionMode: "range",
    value: marks,
    onValueChange: (d: DatePickerValueChangeDetails) => {
      const [s, e] = d.value;
      // Enter on a full range: zag clears the range before it sets the day,
      // but the controlled value puts both dates back, so the day lands
      // beside them. a click starts afresh from the day alone, and so does
      // an Enter
      if (marks.length === 2 && s && e) {
        api.setValue([picker.focusedValue]);
        return;
      }
      if (s && !e && kept) {
        api.setValue(s.compare(kept) <= 0 ? [s, kept] : [kept, s]);
        // the pick ends the range, so it closes as an end's pick does: zag
        // still waits on an end, and would draw a band to the pointer. it
        // gives focus back to its trigger only on Escape, so the field does
        // once the popup is gone: zag focuses a day a frame after an Enter
        refocus.current = true;
        picker.setOpen(false);
        return;
      }
      const pair: DateInputDateValue[] = [];
      if (s) pair[0] = s;
      if (e) pair[1] = e;
      api.setValue(pair);
    },
    min: lo ? parseDate(lo) : undefined,
    max: hi ? parseDate(hi) : undefined,
    numOfMonths: wide ? 2 : 1,
    disabled,
    invalid: invalid.some(Boolean),
    // open stays the machine's, so its own close after an end's pick and on
    // a press outside places focus as zag means it to
    onOpenChange: (d) => {
      // before zag focuses and places the popup, a frame from now
      if (d.open) theme.place();
      // zag opens on its first mark, and an end alone is none
      if (d.open && lone_end) picker.setFocusedValue(lone_end);
      set_open(d.open);
    },
    // fixed: a theme scope or a dialog may clip with overflow. on a phone
    // the popup is the box's own width
    positioning: {
      placement: "bottom-start",
      gutter: 8,
      strategy: "fixed",
      sameWidth: !wide,
    },
  });

  const root = useRef<HTMLDivElement>(null);
  const focus_button = useCallback(
    () =>
      root.current
        ?.querySelector<HTMLElement>(
          '[data-scope="date-picker"][data-part="trigger"]'
        )
        ?.focus({ preventScroll: true }),
    []
  );

  // zag closes on Escape without forgetting a start picked and its end
  // still awaited, so the next pick, even after the start is cleared, would
  // land as that end. the field takes Escape first (zag listens on the
  // document's capture, the window's comes before it) and closes with zag's
  // CLOSE, which does forget it; focus goes back to the calendar button
  const latest_picker = useRef(picker);
  latest_picker.current = picker;
  useEffect(() => {
    if (!open) return;
    const on_key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      e.preventDefault();
      refocus.current = true;
      latest_picker.current.setOpen(false);
      // at once, so a Tab while the popup closes leaves from the button
      focus_button();
    };
    window.addEventListener("keydown", on_key, true);
    return () => window.removeEventListener("keydown", on_key, true);
  }, [open, focus_button]);

  // what the field last told the app, or was last told by it, read a frame on
  // once zag's segments settle (see date-field)
  const pair = `${shown[0]}|${shown[1]}`;
  const reported = useRef(`${start}|${end}`);
  // zag commits a start cleared to its last segment as an empty value, which
  // takes the end's date with it: the end the field last reported is put back
  const blank = (index: number) =>
    api.getSegments({ index }).every((s) => !s.isEditable || s.isPlaceholder);
  const end_lost = pair === "|" && blank(0) && blank(1);
  // set once this field is replaced for a pair the app set: what it still
  // shows is the edit the app overrode, never to be reported
  const replaced = useRef(false);
  // the pair the segments showed when the app set its own over it, until
  // they show another: a frame armed before zag re-renders them reads it
  const overridden = useRef<string | null>(null);
  // an edit is never lost to the frame: a report still waiting goes out when
  // focus leaves the field or the field unmounts (a start cleared to its last
  // segment is left to the frame, which restores the end)
  const latest = useRef({ pair, end_lost, on_change, api });
  latest.current = { pair, end_lost, on_change, api };
  const stale_pair = (p: string) =>
    replaced.current || p === reported.current || p === overridden.current;
  const flush = useRef(() => {
    const now = latest.current;
    if (now.end_lost || stale_pair(now.pair)) return;
    reported.current = now.pair;
    const [s, e] = now.pair.split("|");
    now.on_change(s, e);
  });
  useEffect(() => {
    const send = flush.current;
    return () => send();
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new pair, or the end lost, is what re-arms the frame, and the frame reads them from the ref
  useEffect(() => {
    if (pair !== overridden.current) overridden.current = null;
    const frame = requestAnimationFrame(() => {
      const now = latest.current;
      if (stale_pair(now.pair)) return;
      const kept = reported.current.split("|")[1];
      const in_start = root.current
        ?.querySelector('[data-part="segment-group"]')
        ?.contains(document.activeElement);
      if (now.end_lost && kept && in_start) {
        now.api.setValue(to_pair("", kept));
        return;
      }
      reported.current = now.pair;
      const [s, e] = now.pair.split("|");
      now.on_change(s, e);
    });
    return () => cancelAnimationFrame(frame);
  }, [pair, end_lost]);
  // a pair from the app that the field did not report: the app set it. a pair
  // equal to the last report is not one, whatever the segments hold (see
  // date-field)
  useEffect(() => {
    const next = `${start}|${end}`;
    if (next === reported.current) return;
    reported.current = next;
    const value = to_pair(start, end);
    if (pair !== next) overridden.current = pair;
    if (!value.length) api.clearValue();
    else if (hash_of(api.value) !== hash_of(value)) api.setValue(value);
    else if (pair !== next) {
      replaced.current = true;
      stale();
    }
  }, [start, end, api, pair, stale]);

  useEffect(() => {
    const el = root.current;
    return el ? guard_segment_focus(el) : undefined;
  }, []);

  const label_id = `${uid}label`;
  const described =
    [hint ? hint_id : undefined, error ? error_id : undefined]
      .filter(Boolean)
      .join(" ") || undefined;
  const sides = [
    { side: "start", name: start_name, group_label: start_label },
    { side: "end", name: end_name, group_label: end_label },
  ];
  // the second month is the first's offset: zag pages both as one view
  const first = {
    weeks: picker.weeks,
    range: picker.visibleRange,
    title: picker.visibleRangeText.start,
  };
  const months = wide
    ? [
        { ...first, prev: true, next: false },
        {
          ...month_of(picker.getOffset({ months: 1 })),
          prev: false,
          next: true,
        },
      ]
    : [{ ...first, prev: true, next: true }];

  return (
    <DateInput.RootProvider
      value={api}
      ref={root}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) flush.current();
      }}
      role="group"
      aria-labelledby={label_id}
      aria-describedby={described}
      className={`min-inline-0 ${classes}`}
    >
      <DateInput.Label id={label_id} className={`label ${hint ? "" : "mbe-1"}`}>
        {label}
      </DateInput.Label>
      {hint ? (
        <p id={hint_id} className="text-gray-11 text-sm mbe-2 break-words">
          {hint}
        </p>
      ) : null}
      <DatePicker.RootProvider
        value={picker}
        lazyMount
        unmountOnExit
        onExitComplete={() => {
          if (!refocus.current) return;
          refocus.current = false;
          // only a focus still in this popup, or nowhere, goes back: a
          // segment pressed while it closed keeps the keys typed there
          const at = document.activeElement;
          if (at && at !== document.body && !theme.host.current?.contains(at))
            return;
          focus_button();
        }}
      >
        <DatePicker.Control
          ref={theme.anchor as RefObject<HTMLDivElement | null>}
          className={box}
          data-invalid={invalid.some(Boolean) || undefined}
        >
          <DateInput.Control className={dates}>
            {sides.map(({ side, group_label }, index) => (
              <SegmentsOf
                key={side}
                index={index}
                label={group_label}
                label_id={`${uid}group${index}`}
                invalid={invalid[index]}
                dash={index === 1}
              />
            ))}
          </DateInput.Control>
          {/* no tips on the calendar's buttons: a tip's trigger writes its own
              id over zag's, and zag finds its trigger by id to give focus back
              on close */}
          <DatePicker.Trigger asChild>
            <BareIconButton
              tip={false}
              aria-label="Choose dates"
              icon={<Calendar aria-hidden="true" />}
              classes="ms-auto"
            />
          </DatePicker.Trigger>
        </DatePicker.Control>
        <Portal container={theme.host}>
          <DatePicker.Positioner className="z-floating!">
            <DatePicker.Content className={popup}>
              <DatePicker.View view="day" className="flex gap-6">
                {months.map((m) => (
                  <div
                    key={m.range.start.toString()}
                    className="min-inline-0 flex-1 sm:flex-none"
                  >
                    <div className={month_head}>
                      {m.prev ? (
                        <DatePicker.PrevTrigger asChild>
                          <BareIconButton
                            tip={false}
                            aria-label="Previous month"
                            icon={<ChevronLeft aria-hidden="true" />}
                          />
                        </DatePicker.PrevTrigger>
                      ) : (
                        <span />
                      )}
                      <span className="text-center font-medium">{m.title}</span>
                      {m.next ? (
                        <DatePicker.NextTrigger asChild>
                          <BareIconButton
                            tip={false}
                            aria-label="Next month"
                            icon={<ChevronRight aria-hidden="true" />}
                            classes="justify-self-end"
                          />
                        </DatePicker.NextTrigger>
                      ) : null}
                    </div>
                    <DatePicker.Table className={table}>
                      <DatePicker.TableHead>
                        <DatePicker.TableRow>
                          {picker.weekDays.map((w) => (
                            <DatePicker.TableHeader
                              key={w.long}
                              className={weekday}
                            >
                              {w.short.slice(0, 2)}
                            </DatePicker.TableHeader>
                          ))}
                        </DatePicker.TableRow>
                      </DatePicker.TableHead>
                      <DatePicker.TableBody>
                        {m.weeks.map((week) => (
                          <DatePicker.TableRow key={week[0].toString()}>
                            {week.map((d) => (
                              <DatePicker.TableCell
                                key={d.toString()}
                                value={d}
                                visibleRange={m.range}
                                aria-selected={picked(d)}
                                className={cell}
                              >
                                <DatePicker.TableCellTrigger className={day}>
                                  {d.day}
                                </DatePicker.TableCellTrigger>
                              </DatePicker.TableCell>
                            ))}
                          </DatePicker.TableRow>
                        ))}
                      </DatePicker.TableBody>
                    </DatePicker.Table>
                  </div>
                ))}
              </DatePicker.View>
            </DatePicker.Content>
          </DatePicker.Positioner>
        </Portal>
      </DatePicker.RootProvider>
      {error ? (
        <p id={error_id} className="field-err mbs-1">
          {error}
        </p>
      ) : null}
      {sides.map(({ side, name }, index) => (
        // asChild, so the name is the one given: zag suffixes `[index]` to a
        // name it is handed for a range
        <DateInput.HiddenInput key={side} index={index} asChild>
          <input name={name} value={shown[index]} />
        </DateInput.HiddenInput>
      ))}
    </DateInput.RootProvider>
  );
}

type Offset = ReturnType<ReturnType<typeof useDatePicker>["getOffset"]>;
const month_of = (o: Offset) => ({
  weeks: o.weeks,
  range: o.visibleRange,
  title: o.visibleRangeText.start,
});

/** one date's month, day and year: a `group` named by `label`, the en dash
 *  before the end's. the name is a hidden element the group points at: zag
 *  points each group at a label of its own that nothing renders, and that
 *  reference outranks an `aria-label` */
function SegmentsOf({
  index,
  label,
  label_id,
  invalid,
  dash,
}: {
  index: number;
  label: string;
  label_id: string;
  invalid: boolean;
  dash: boolean;
}) {
  return (
    <>
      {dash ? (
        <span aria-hidden="true" className="text-gray-11">
          –
        </span>
      ) : null}
      <DateInput.SegmentGroup
        index={index}
        aria-labelledby={label_id}
        className="flex items-center-safe"
      >
        <DateInput.SegmentContext>
          {(seg) => (
            <DateInput.Segment
              segment={seg}
              className={index === 0 ? start_segment : segment}
              {...(seg.isEditable && {
                "aria-invalid": invalid || undefined,
              })}
            />
          )}
        </DateInput.SegmentContext>
      </DateInput.SegmentGroup>
      <span id={label_id} hidden>
        {label}
      </span>
    </>
  );
}
