import type { ILog, ISeriesPoint } from "./interfaces";

export interface IPerformance {
  /** `perf`: what the holding was worth, usd. NaN on the last point when the
   * latest log has no row for the nonprofit.
   * `invested`: the first holding plus the net put in since, usd */
  points: { date: string; perf: number; invested: number }[];
  /** gain over the last `invested`, as a fraction. null when that is zero or
   * less, otherwise NaN when the last `perf` is */
  total_return: number | null;
}

/** a nonprofit's return over `series` (oldest first), brought up to `ltd`,
 * the latest nav log */
export function npo_performance(
  npo_id: number,
  series: ISeriesPoint[],
  ltd: Pick<ILog, "date" | "price" | "holders">
): IPerformance {
  const units = ltd.holders[npo_id];
  const items = series.concat([
    {
      date: ltd.date,
      units: units || 0,
      price: ltd.price,
      value: units * ltd.price,
    },
  ]);

  let invested = items[0].value;
  let perf = 0;
  const points: IPerformance["points"] = [];

  for (let i = 1; i < items.length; i++) {
    const curr = items[i];
    invested += (curr.units - items[i - 1].units) * curr.price;
    perf = curr.value;
    points.push({ date: curr.date, perf, invested });
  }

  return {
    points,
    total_return: invested > 0 ? (perf - invested) / invested : null,
  };
}
