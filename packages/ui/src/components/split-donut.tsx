/** in the 14 by 14 view box: the ring's midline, its length, the gap between
 *  two arcs and the shortest arc drawn. */
const RADIUS = 5.25;
const LENGTH = 2 * Math.PI * RADIUS;
const GAP = 1;
const MIN_ARC = 2;

/** by position; full literal class strings, never composed: tailwind v4 is a
 *  jit over source text. the hover inks follow the button or link around the
 *  ring, not the ring, so its whole hit area moves them; one that is off
 *  leaves them at rest. */
const INK = [
  "stroke-primary [@media(hover:hover)_and_(pointer:fine)]:in-[:is(button,a[href]):not(:disabled,[aria-disabled=true]):hover]:stroke-(--primary-hover) in-[:is(button,a[href]):not(:disabled,[aria-disabled=true]):active]:stroke-(--primary-hover)",
  "stroke-warning [@media(hover:hover)_and_(pointer:fine)]:in-[:is(button,a[href]):not(:disabled,[aria-disabled=true]):hover]:stroke-(--warning-hover) in-[:is(button,a[href]):not(:disabled,[aria-disabled=true]):active]:stroke-(--warning-hover)",
  "stroke-success [@media(hover:hover)_and_(pointer:fine)]:in-[:is(button,a[href]):not(:disabled,[aria-disabled=true]):hover]:stroke-(--success-hover) in-[:is(button,a[href]):not(:disabled,[aria-disabled=true]):active]:stroke-(--success-hover)",
];

const ARC = "transition-colors duration-fast";

type Arc = { ink: string; length: number; start: number };

/** two or more shares above 0, each arc its part of the ring less a gap. an
 *  arc under the shortest is drawn at it, and the largest gives up what that
 *  adds, so the arcs and their gaps still fill the ring. */
function arcs_of(drawn: { ink: string; share: number }[]): Arc[] {
  const sum = drawn.reduce((total, d) => total + d.share, 0);
  const parts = drawn.map((d) => (d.share / sum) * LENGTH - GAP);
  const lengths = parts.map((l) => Math.max(l, MIN_ARC));
  const added = lengths.reduce((total, l, i) => total + l - parts[i], 0);
  lengths[parts.indexOf(Math.max(...parts))] -= added;
  let start = GAP / 2;
  return drawn.map(({ ink }, i) => {
    const arc = { ink, length: lengths[i], start };
    start += lengths[i] + GAP;
    return arc;
  });
}

type Props = {
  /** one to three shares of one whole, in any unit they share. the place sets
   *  the ink: `--primary`, `--warning`, then `--success`. a share of 0 or less
   *  draws nothing, and the ones after it keep their own ink. */
  shares: readonly [number, number?, number?];
  /** appended last. */
  classes?: string;
};

/** a 14px ring split into up to three arcs, clockwise from the top. it is
 *  `aria-hidden`: the button or link around it says the shares in its name. */
export function SplitDonut({ shares, classes = "" }: Props) {
  const drawn = shares.flatMap((share = 0, i) =>
    share > 0 ? [{ ink: INK[i], share }] : []
  );
  return (
    <svg
      viewBox="0 0 14 14"
      fill="none"
      strokeWidth={3.5}
      aria-hidden="true"
      className={`size-3.5 shrink-0 ${classes}`}
    >
      {drawn.length > 1
        ? arcs_of(drawn).map((a) => (
            <circle
              key={a.ink}
              cx={7}
              cy={7}
              r={RADIUS}
              // a circle's stroke starts at 3 o'clock
              transform="rotate(-90 7 7)"
              // a gap as long as the ring, so the dash is drawn once
              strokeDasharray={`${a.length.toFixed(2)} ${LENGTH.toFixed(2)}`}
              strokeDashoffset={(-a.start).toFixed(2)}
              className={`${ARC} ${a.ink}`}
            />
          ))
        : drawn.map(({ ink }) => (
            <circle
              key={ink}
              cx={7}
              cy={7}
              r={RADIUS}
              className={`${ARC} ${ink}`}
            />
          ))}
    </svg>
  );
}
