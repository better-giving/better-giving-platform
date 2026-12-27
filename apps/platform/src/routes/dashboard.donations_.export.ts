import { safeParse } from "valibot";
import { user_ctx } from "#/.server/auth";
import { donations_search } from "@/donations/schema";
import { resp, search } from "@/helpers/https";
import { user_donations_all } from "$/pg/queries/donation";
import type { Route } from "./+types/dashboard.donations_.export";
import { to_row } from "./dashboard.donations._index/helpers";
import { statuses_of } from "./dashboard.donations._index/status";

/** every row of the donor's Export CSV, under the page's status filter and
 * within the dates asked for */
export const loader = async ({ context, url }: Route.LoaderArgs) => {
  const user = context.get(user_ctx);
  const raw = search(url);
  const p = safeParse(donations_search, raw);
  if (p.issues) throw resp.status(400, p.issues[0].message);
  const { date_start, date_end } = p.output;
  const items = await user_donations_all(user.email, {
    statuses: statuses_of(raw.status),
    date_start,
    date_end,
  });

  return resp.json({ items: items.map(to_row) }, 200, {
    "cache-control": "private, no-store",
  });
};
