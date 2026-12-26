/** whole percent of the goal, rounded down, so 8,999 of 9,000 reads 99 and
 *  never 100 before the goal is met. multiplying first keeps whole amounts
 *  exact: 29 / 100 * 100 is 28.999…, which floors to 28. */
export function percent(value: number, max: number): number {
  if (max <= 0 || value <= 0) return 0;
  return Math.floor((value * 100) / max);
}

type Props = {
  /** the amount so far, in the same unit as `max`. absent, the bar is
   *  indeterminate: work is under way and its extent is not known. it carries
   *  no `aria-valuenow` or `aria-valuetext` and draws no percentage. */
  value?: number;
  /** the goal */
  max: number;
  /** the progressbar's accessible name. @default "Amount raised" */
  label?: string;
  /** the percentage beside the bar. it is aria-hidden either way: the bar's
   *  aria-valuetext already says it. @default true */
  show_percent?: boolean;
  /** what the bar says it is at, from the whole percent.
   *  @default (pct) => `${pct}% of goal` */
  valuetext?: (pct: number) => string;
  /** appended last, on the row that holds the bar and the percentage. */
  classes?: string;
};

const of_goal = (pct: number) => `${pct}% of goal`;

/** the indeterminate fill, full literal class strings: 40% of the track, swept
 *  across it unless the reader has asked for less motion. under reduced
 *  motion it holds still as stripes over the whole track, the --primary and
 *  --panel pair the sweep draws, in the system ink under forced colors: a
 *  faded fill would sink into the track on the dark ground. */
const indeterminate_fill = [
  "inline-2/5 motion-safe:animate-progress-indeterminate motion-safe:rtl:animate-progress-indeterminate-rtl",
  "motion-reduce:inline-full motion-reduce:translate-none motion-reduce:animate-none motion-reduce:bg-transparent motion-reduce:shadow-none",
  "motion-reduce:bg-[image:repeating-linear-gradient(135deg,var(--primary)_0_calc(var(--spacing)*1.5),transparent_calc(var(--spacing)*1.5)_calc(var(--spacing)*3))]",
  "motion-reduce:forced-colors:bg-transparent motion-reduce:forced-colors:bg-[image:repeating-linear-gradient(135deg,CanvasText_0_calc(var(--spacing)*1.5),transparent_calc(var(--spacing)*1.5)_calc(var(--spacing)*3))]",
].join(" ");

/** a goal bar (or, with no `value`, a bar for work of unknown extent): an 8px track, a fill on --primary that turns --success once the
 *  goal is met, and the whole percent beside it. over the goal the fill stops
 *  at full while the percentage keeps counting. captions around it are the
 *  caller's plain text. */
export function Progress({
  value,
  max,
  label = "Amount raised",
  show_percent = true,
  valuetext = of_goal,
  classes = "",
}: Props) {
  const indeterminate = value === undefined;
  const pct = percent(value ?? 0, max);
  const shown = Math.min(pct, 100);
  // full literal class strings: tailwind compiles only what the source spells
  const state = indeterminate
    ? "indeterminate"
    : pct >= 100
      ? "met"
      : pct === 0
        ? "empty"
        : undefined;
  const fill =
    state === "met"
      ? "bg-success shadow-track-fill"
      : state === "empty"
        ? "bg-primary"
        : "bg-primary shadow-track-fill";
  return (
    <div className={`flex items-center-safe gap-3 ${classes}`}>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={indeterminate ? undefined : shown}
        aria-valuetext={indeterminate ? undefined : valuetext(pct)}
        data-state={state}
        // forced colors repaint the track to Canvas and drop its shadow: the
        // outline keeps the goal's extent where the fill hasn't reached. the
        // indeterminate sweep is cut at the track's ends
        className="block-2 flex-1 rounded-full bg-panel inset-shadow-track data-[state=indeterminate]:overflow-clip forced-colors:outline forced-colors:outline-[CanvasText]"
      >
        <div
          // forced colors repaint the track and the fill alike: the fill opts
          // out and takes the system ink, as the radio's dot does
          className={`block-full rounded-full transition-[width] duration-slow ease-linear forced-colors:forced-color-adjust-none forced-colors:bg-[CanvasText] ${fill} ${indeterminate ? indeterminate_fill : ""}`}
          style={indeterminate ? undefined : { width: `${shown}%` }}
        />
      </div>
      {show_percent && !indeterminate && (
        <span
          aria-hidden="true"
          className="figures min-inline-13 text-end text-sm font-semibold"
        >
          {pct}%
        </span>
      )}
    </div>
  );
}
