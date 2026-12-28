import report_phone from "#/assets/landing/year-end-report-phone.webp";
import report_wide from "#/assets/landing/year-end-report.webp";
import { Art } from "./art";
import { campaigns, NONPROFIT, TOTAL } from "./example";
import { FigureAt } from "./figure";
import styles from "./pictures.module.css";

interface IBoard {
  classes?: string;
}

export function Board({ classes = "" }: IBoard) {
  return (
    <section
      className={`${classes} @container overflow-x-clip bg-accent-3 pt-14 pb-5 sm:pb-14`}
    >
      {/* `page` from sm up. below it the drawing brings its own margin */}
      <div className="mx-auto max-w-7xl sm:px-5 md:flex md:items-center md:px-10 2xl:max-w-384">
        <h2 className="px-5 text-3xl/9 font-medium tracking-tight max-[359px]:text-2xl/7.5 sm:px-0 sm:text-4.5xl/12 md:order-1 lg:text-5xl/13 xl:text-6xl/16.5">
          <span className="max-md:block lg:block">When the board meets,</span>{" "}
          <span className="max-md:block lg:block">you’ll be ready.</span>
        </h2>
        <div
          role="img"
          aria-label="Example. The question “Write our year-end summary.” stands above a printed, stapled report for Lanternfield Community Gardens: $26,580.50 raised in 3 campaigns, each with its amount. Spring planting brought in the most."
          className={`${styles.report} mt-3.5 sm:mt-10 md:mt-0`}
        >
          {/* hidden for the page's markdown version too, as in screen.tsx */}
          <div aria-hidden inert className={styles.stage}>
            <Art
              loading="lazy"
              phone={{ src: report_phone, width: 335, height: 548 }}
              wide={{ src: report_wide, width: 600, height: 640 }}
            />
            <p className={styles.request}>Write our year-end summary.</p>
            <Sheet {...phone_sheet} classes={styles.phone} />
            <Sheet {...wide_sheet} classes={styles.wide} />
          </div>
        </div>
      </div>
    </section>
  );
}

interface IText {
  /** its foot line */
  y: number;
  size: number;
}

/** where the words and lines stand on the paper, measured off the drawing */
interface ISheet {
  width: number;
  height: number;
  /** the same on both sides */
  margin: number;
  org: IText;
  example: IText;
  title: IText;
  total: IText;
  raised: IText;
  /** the table's first and last line */
  table: [top: number, bottom: number];
  rows: [y: number, y: number, y: number];
  row_size: number;
  /** the thin lines between the rows */
  between: [y: number, y: number];
  end_size: number;
  end: { words: string; y: number }[];
}

const phone_sheet: ISheet = {
  width: 312,
  height: 428,
  margin: 22,
  org: { y: 40, size: 16 },
  example: { y: 406, size: 16 },
  title: { y: 88, size: 29 },
  total: { y: 142, size: 40 },
  raised: { y: 167, size: 16 },
  table: [188, 304],
  rows: [219, 253, 287],
  row_size: 16,
  between: [230, 264],
  end_size: 16,
  end: [
    { words: "Spring planting brought", y: 344 },
    { words: "in the most.", y: 366 },
  ],
};

const wide_sheet: ISheet = {
  width: 452,
  height: 528,
  margin: 40,
  org: { y: 62, size: 17 },
  example: { y: 62, size: 17 },
  title: { y: 134, size: 40 },
  total: { y: 212, size: 52 },
  raised: { y: 245, size: 18 },
  table: [282, 424],
  rows: [320, 360, 400],
  row_size: 18,
  between: [334, 374],
  end_size: 19,
  end: [{ words: "Spring planting brought in the most.", y: 474 }],
};

function Sheet({
  classes,
  width,
  height,
  margin,
  ...at
}: ISheet & { classes: string }) {
  const right = width - margin;
  const line = { x: margin, width: right - margin };

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      fill="currentColor"
      className={`${styles.sheet} ${classes}`}
    >
      <text
        x={margin}
        y={at.org.y}
        fontSize={at.org.size}
        className={styles.org}
      >
        {NONPROFIT}
      </text>
      <text
        x={right}
        y={at.example.y}
        fontSize={at.example.size}
        className={styles.end}
      >
        Example
      </text>
      <text
        x={margin}
        y={at.title.y}
        fontSize={at.title.size}
        className={styles.heading}
      >
        Year-end summary
      </text>
      <FigureAt
        amount={TOTAL}
        x={margin}
        {...at.total}
        className={styles.total}
      />
      <text x={margin} y={at.raised.y} fontSize={at.raised.size}>
        raised in 3 campaigns
      </text>
      {at.table.map((y) => (
        <rect key={y} {...line} y={y} height={1.25} className={styles.rule} />
      ))}
      {campaigns.map(({ name, raised }, i) => (
        <g key={name}>
          <text x={margin} y={at.rows[i]} fontSize={at.row_size}>
            {name}
          </text>
          <FigureAt
            amount={raised}
            x={right}
            y={at.rows[i]}
            size={at.row_size}
            end
          />
        </g>
      ))}
      {at.between.map((y) => (
        <rect key={y} {...line} y={y} height={1} className={styles.hairline} />
      ))}
      {at.end.map(({ words, y }) => (
        <text key={y} x={margin} y={y} fontSize={at.end_size}>
          {words}
        </text>
      ))}
    </svg>
  );
}
