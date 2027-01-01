import { isMonday } from "date-fns";
import { YYYYMMDD } from "@/helpers/date";
import type { ILog } from "@/nav";
import { db } from "$/pg/db";
import {
  nav_lock,
  nav_log_put,
  nav_ltd,
  next_nav_date,
} from "$/pg/queries/nav";
import { update_tickers } from "./update-tickers";

export async function index() {
  const now = new Date();
  const now_day_num = YYYYMMDD(now);

  const latest = await nav_ltd();

  if (latest.units === 0) {
    console.info("portfolio has 0 units");
    return { statusCode: 201 };
  }

  const ltd_day_num = YYYYMMDD(latest.price_updated);

  if (now_day_num === ltd_day_num) {
    console.info(`No updates needed for day ${now_day_num}`);
    return { statusCode: 202 };
  }

  // Fetch market quotes outside the DB transaction, then lock and re-read
  // the latest NAV snapshot so units and cash added in flight are kept.
  const updated_tickers = await update_tickers(
    Object.values(latest.composition)
  );
  const quotes = new Map(updated_tickers.map((t) => [t.id, t]));

  const outcome = await db.transaction(async (tx) => {
    await nav_lock(tx);
    const current = await nav_ltd(tx);

    if (current.units === 0) {
      console.info("portfolio has 0 units");
      return { statusCode: 201 as const };
    }

    const timestamp = next_nav_date(new Date().toISOString(), current.date);
    const commit_now = new Date(timestamp);
    const commit_day_num = YYYYMMDD(commit_now);
    const current_day_num = YYYYMMDD(current.price_updated);

    if (now_day_num === current_day_num || commit_day_num <= current_day_num) {
      console.info(`No updates needed for day ${commit_day_num}`);
      return { statusCode: 202 as const };
    }

    const composition_list = Object.values(current.composition).map((t) => {
      const q = quotes.get(t.id);
      if (!q) return t;
      return {
        ...t,
        price: q.price,
        price_date: q.price_date,
        value: t.qty * q.price,
      };
    });

    const portfolio_value = composition_list.reduce(
      (acc, t) => acc + t.value,
      0
    );

    const updated_ltd: ILog = {
      ...current,
      reason: "daily price update",
      date: timestamp,
      composition: Object.fromEntries(composition_list.map((t) => [t.id, t])),
      price: portfolio_value / current.units,
      price_updated: timestamp,
      value: portfolio_value,
      holders: Object.fromEntries(
        Object.entries(current.holders).filter(([_, v]) => v > 0)
      ),
    };

    await nav_log_put(tx, updated_ltd, {
      day: true,
      week: isMonday(commit_now),
    });
    return { statusCode: 200 as const, updated_ltd };
  });

  if (outcome.statusCode === 200) {
    console.info("Updated LTD:", outcome.updated_ltd);
  }
  return { statusCode: outcome.statusCode };
}
