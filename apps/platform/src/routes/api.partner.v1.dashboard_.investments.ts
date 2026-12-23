import { npo_performance } from "@/nav";
import { usd_minor } from "$/connector/money";
import { no_store, page_query } from "$/partner/dashboard/page";
import {
  balance_tx_row,
  composition_row,
  deposit_row,
  performance_row,
} from "$/partner/dashboard/rows";
import { partner_route } from "$/partner/gate";
import { open_member } from "$/partner/member-gate";
import { problem } from "$/partner/problem";
import { db } from "$/pg/db";
import { bal_tx_npo_txs } from "$/pg/queries/bal-tx";
import { nav_ltd, npo_series } from "$/pg/queries/nav";
import { npo_get } from "$/pg/queries/npo";
import type { Route } from "./+types/api.partner.v1.dashboard_.investments";

/** the investments page: its balance at today's unit price, the fund's mix,
 * its return, its transactions a page at a time, and the deposit panel's wire
 * details */
export const loader = partner_route(
  async ({ request, context }: Route.LoaderArgs) => {
    const m = await open_member(db, request, "read", context);
    if (m instanceof Response) return m;
    const q = page_query(new URL(request.url), "date");
    if (q instanceof Response) return q;

    const id = m.npo_id;
    const [npo, ltd, series, page] = await Promise.all([
      npo_get(id),
      nav_ltd(),
      npo_series(id),
      bal_tx_npo_txs(id, "lock", q),
    ]);
    return no_store({
      balance_minor: usd_minor((npo?.lock_units ?? 0) * ltd.price),
      fund: { composition: composition_row(ltd.composition, ltd.value) },
      performance: performance_row(npo_performance(id, series, ltd)),
      transactions: page.items.map(balance_tx_row),
      next_cursor: page.next ?? null,
      deposit: deposit_row({ id, name: npo?.name ?? null }, "investments"),
    });
  }
);

export const action = partner_route(async () => problem("not_found"));
