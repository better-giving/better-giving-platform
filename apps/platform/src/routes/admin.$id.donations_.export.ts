import { safeParse } from "valibot";
import { admin_ctx } from "#/.server/auth";
import { donations_search } from "@/donations/schema";
import { resp, search } from "@/helpers/https";
import { npo_donations_all } from "$/pg/queries/dist";
import type { Route } from "./+types/admin.$id.donations_.export";
import { to_csv_row } from "./admin.$id.donations/helpers";

/** every row of the nonprofit's Export CSV, within the dates in the page's url */
export const loader = async ({ context, url }: Route.LoaderArgs) => {
  const id = context.get(admin_ctx);

  const p = safeParse(donations_search, search(url));
  if (p.issues) throw resp.status(400, p.issues[0].message);
  const { date_start, date_end } = p.output;
  const items = await npo_donations_all(id, { date_start, date_end });

  return resp.json({ items: items.map(to_csv_row) }, 200, {
    "cache-control": "private, no-store",
  });
};
