import { type Amount, figures, type Glyph, glyphs } from "./figures";

const shape_id: Record<Glyph, string> = {
  "0": "digit-0",
  "1": "digit-1",
  "2": "digit-2",
  "3": "digit-3",
  "4": "digit-4",
  "5": "digit-5",
  "6": "digit-6",
  "8": "digit-8",
  $: "digit-dollar",
  ",": "digit-comma",
  ".": "digit-point",
};

/** the shapes the amounts on the page place. goes on the page a single time,
 *  before the first amount */
export function FigureShapes() {
  return (
    <svg width={0} height={0} aria-hidden className="absolute">
      <defs>
        {(Object.keys(glyphs) as Glyph[]).map((g) => (
          <path key={g} id={shape_id[g]} d={glyphs[g]} />
        ))}
      </defs>
    </svg>
  );
}

interface IFigure {
  amount: Amount;
  className?: string;
}

/** an amount at its type size. its box goes from the top of the `$` to the foot
 *  of the comma */
export function Figure({ amount, className }: IFigure) {
  const width = width_of(amount);
  return (
    <svg
      viewBox={`0 -780 ${width} 930`}
      fill="currentColor"
      className={className}
      style={{ width: `${width / 1000}em`, height: "0.93em" }}
      aria-hidden
    >
      <Digits amount={amount} />
    </svg>
  );
}

interface IFigureAt extends IFigure {
  /** the left end of the amount, or its right end when `end` */
  x: number;
  /** its foot line */
  y: number;
  size: number;
  end?: boolean;
}

/** the same amount placed inside another drawing */
export function FigureAt({ amount, className, x, y, size, end }: IFigureAt) {
  const scale = size / 1000;
  const left = end ? x - width_of(amount) * scale : x;
  return (
    <g
      transform={`translate(${left.toFixed(1)} ${y}) scale(${scale})`}
      className={className}
    >
      <Digits amount={amount} />
    </g>
  );
}

function Digits({ amount }: Pick<IFigure, "amount">) {
  return [...amount].map((char, i) => (
    // oxlint-disable-next-line react/no-array-index-key -- a place in a fixed string
    <use key={i} href={`#${shape_id[char as Glyph]}`} x={figures[amount][i]} />
  ));
}

const width_of = (amount: Amount) => figures[amount][amount.length];
