import { Slider as Ark } from "@ark-ui/react/slider";
import { type PointerEvent as ReactPointerEvent, useId } from "react";

type Common = {
  /** names the slider: drawn above the track, or kept as the accessible name
   *  alone with `hide_label`. with two thumbs it names their group. */
  label: string;
  /** keeps `label` as the accessible name without drawing it, where text
   *  beside the slider already says the same thing. */
  hide_label?: boolean;
  /** help under the label; each thumb is described by it. */
  hint?: string;
  /** the lowest value. ignored with `stops`. @default 0 */
  min?: number;
  /** the highest value. ignored with `stops`. @default 100 */
  max?: number;
  /** the distance one arrow key moves a thumb. ignored with `stops`.
   *  @default 1 */
  step?: number;
  /** the whole scale as each stop reads, lowest first, two at least: the value
   *  is then a position along it (0 to `stops.length - 1`), never a figure, and
   *  each thumb is announced by its stop's text. */
  stops?: readonly string[];
  /** a value as the readout, the ends and `aria-valuetext` read it ("$25").
   *  not used with `stops`, whose text is the reading. */
  format?: (value: number) => string;
  /** draws the value at the end of the label row, a pair as "$25 – $500".
   *  @default false */
  show_readout?: boolean;
  /** draws `min` and `max` (or the first and last stop) under the track's
   *  ends. @default false */
  show_ends?: boolean;
  /** muted, out of the tab order, and nothing submitted. */
  disabled?: boolean;
  /** appended last, on the root. */
  classes?: string;
};

type One = Common & {
  /** one thumb */
  value: number;
  on_change: (value: number) => void;
  thumb_labels?: never;
  /** what the thumb is read out as, where it stands for a figure its value
   *  only approximates; overrides `format` and the stop's text. */
  readings?: readonly [string | undefined];
  /** the hidden input's name: the value submits with its form. without it,
   *  nothing does. */
  name?: string;
};

type Two = Common & {
  /** two thumbs, lower first. they never cross, and may meet. */
  value: readonly [number, number];
  on_change: (value: [number, number]) => void;
  /** each thumb's accessible name, lower first. */
  thumb_labels: readonly [string, string];
  /** what each thumb is read out as, lower first; an entry left out reads as
   *  its value. */
  readings?: readonly [string | undefined, string | undefined];
  /** one name, given to both hidden inputs (lower first), or one each. without
   *  it, nothing submits. */
  name?: string | readonly [string, string];
};

type Props = One | Two;

/** full literal class strings, never composed: tailwind v4 is a jit over
 *  source text. the thumbs are centred on their values, so one at either end
 *  overhangs its row by half its size: the row is inset by that half, and the
 *  track runs on under it to the field's edges. the row is
 *  at least --ds-hit-target tall, and a press anywhere on it moves the nearest
 *  thumb. */
const control =
  "relative flex min-block-(--ds-hit-target) items-center-safe mx-2.5";
const track = "-mx-2.5 block-2 flex-1 rounded-full bg-panel inset-shadow-track";
const range = "block-full rounded-full bg-primary data-disabled:bg-gray-9";
/** a 20px --primary disc with a 2px --surface edge. Ark places it along the
 *  row; this centres it across. its hit area is a --ds-hit-target square,
 *  never smaller than the disc. dragging keeps the hover colour and draws a
 *  4px --secondary-active halo. */
const thumb =
  "inset-bs-1/2 -translate-y-1/2 size-5 cursor-grab rounded-full border-2 border-surface bg-primary shadow-track-fill transition-colors hover:bg-(--primary-hover) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring data-dragging:cursor-grabbing data-dragging:bg-(--primary-hover) data-dragging:ring-4 data-dragging:ring-secondary-active data-disabled:cursor-not-allowed data-disabled:bg-gray-9 after:absolute after:inset-[min(0px,calc((100%-var(--ds-hit-target))/2))]";

/** a press on a thumb's hit area outside its drawn disc goes to the row
 *  instead, which moves the nearest thumb: Ark gives a press on a thumb to
 *  that thumb, and two thumbs' areas overlap where they meet. */
function route_to_row(e: ReactPointerEvent<HTMLDivElement>) {
  const target = e.target as Element;
  const hit = target.closest('[data-part="thumb"]');
  if (!hit || e.currentTarget === target) return;
  const r = hit.getBoundingClientRect();
  const dx = e.clientX - (r.left + r.width / 2);
  const dy = e.clientY - (r.top + r.height / 2);
  if (Math.hypot(dx, dy) <= r.width / 2) return;
  e.stopPropagation();
  e.currentTarget.dispatchEvent(new PointerEvent("pointerdown", e.nativeEvent));
}

/** a number, a pair or a position along a named scale, in the field anatomy:
 *  label (with an optional readout at the end of its row), hint, the track
 *  and its thumbs, and the ends under it. Ark's slider gives each thumb the
 *  `slider` role and the arrow, Page, Home and End keys. */
export function Slider(props: Props) {
  const {
    label,
    hide_label,
    hint,
    stops,
    format,
    show_readout,
    show_ends,
    disabled,
    readings,
    classes = "",
  } = props;
  const uid = useId();
  const label_id = `${uid}label`;
  const hint_id = `${uid}hint`;
  const thumb_id = (i: number) => `${uid}thumb${i}`;
  const pair = Array.isArray(props.value);
  const values: number[] = pair
    ? [...(props.value as readonly [number, number])]
    : [props.value as number];
  const min = stops ? 0 : (props.min ?? 0);
  const max = stops ? stops.length - 1 : (props.max ?? 100);
  const step = stops ? 1 : (props.step ?? 1);
  const figure = (v: number) =>
    stops ? (stops[v] ?? "") : format ? format(v) : String(v);
  const reading = (v: number, i: number) => readings?.[i] ?? figure(v);
  const names = (i: number) =>
    typeof props.name === "string" ? props.name : props.name?.[i];

  const head = !hide_label || show_readout;
  const readout = values.map(reading).join(" – ");

  return (
    <Ark.Root
      asChild
      value={values}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      thumbAlignment="center"
      ids={{ label: label_id }}
      // each of two thumbs is named by its own label; one thumb by the
      // slider's label, Ark's default
      aria-labelledby={pair ? [thumb_id(0), thumb_id(1)] : undefined}
      getAriaValueText={({ value, index }) => reading(value, index)}
      onValueChange={({ value }) => {
        if (pair)
          (props.on_change as Two["on_change"])([
            value[0] ?? values[0],
            value[1] ?? values[1],
          ]);
        else (props.on_change as One["on_change"])(value[0] ?? values[0]);
      }}
    >
      {/* Ark reads a root's aria-labelledby as the thumbs' names, so the
          group's own name goes on the element it renders as */}
      <div
        className={`block min-inline-0 ${classes}`}
        {...(pair && { role: "group", "aria-labelledby": label_id })}
      >
        {head ? (
          <div className={`flex items-baseline gap-3 ${hint ? "" : "mbe-1"}`}>
            <Ark.Label
              className={
                hide_label ? "sr-only" : "label data-disabled:text-gray-11"
              }
            >
              {label}
            </Ark.Label>
            {show_readout ? (
              <span
                aria-hidden="true"
                className={`ms-auto figures text-lg leading-none font-medium ${disabled ? "text-gray-11" : ""}`}
              >
                {readout}
              </span>
            ) : null}
          </div>
        ) : (
          <Ark.Label className="sr-only">{label}</Ark.Label>
        )}
        {hint ? (
          <p id={hint_id} className="text-gray-11 text-sm mbe-2 break-words">
            {hint}
          </p>
        ) : null}
        <Ark.Control className={control} onPointerDownCapture={route_to_row}>
          <Ark.Track className={track}>
            <Ark.Range className={range} />
          </Ark.Track>
          {values.map((_, i) => (
            <Ark.Thumb
              key={i === 0 ? "lower" : "upper"}
              index={i}
              name={names(i)}
              className={thumb}
              aria-describedby={hint ? hint_id : undefined}
            >
              {/* unnamed, it submits nothing, and still gives the label's
                `for` its input */}
              <Ark.HiddenInput disabled={disabled} />
            </Ark.Thumb>
          ))}
        </Ark.Control>
        {show_ends ? (
          <div
            aria-hidden="true"
            className="mbs-2 flex justify-between text-xs text-gray-11 tabular-nums"
          >
            <span>{figure(min)}</span>
            <span>{figure(max)}</span>
          </div>
        ) : null}
        {pair
          ? props.thumb_labels?.map((name, i) => (
              <span key={i === 0 ? "lower" : "upper"} id={thumb_id(i)} hidden>
                {name}
              </span>
            ))
          : null}
      </div>
    </Ark.Root>
  );
}
