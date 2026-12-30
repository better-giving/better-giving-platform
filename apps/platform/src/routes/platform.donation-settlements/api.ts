import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { db } from "$/pg/db";
import { date_id_keyset, encode_date_id_cursor } from "$/pg/queries/helpers";
import {
  donation_donors,
  donation_recipients,
  donation_settlements,
  donations,
} from "$/pg/schema/donation";
import { npos } from "$/pg/schema/npo";
import type { Route } from "./+types/route";

export const loader = async ({ url }: Route.LoaderArgs) => {
  const { searchParams: s } = url;
  const cursor = s.get("cursor") || undefined;
  const limit = 20;

  const rows = await db
    .select({
      donation_id: donations.id,
      created_at: donations.created_at,
      donor_name: donation_donors.name,
      donor_email: donation_donors.email,
      npo_name: npos.name,
      net: donation_settlements.net,
      reference: donations.via_extra,
      via: donations.via,
    })
    .from(donations)
    .leftJoin(donation_donors, eq(donations.id, donation_donors.donation_id))
    .leftJoin(
      donation_recipients,
      eq(donations.id, donation_recipients.donation_id)
    )
    .leftJoin(npos, eq(donation_recipients.npo_id, npos.id))
    .leftJoin(
      donation_settlements,
      eq(donations.id, donation_settlements.donation_id)
    )
    .where(
      and(
        inArray(donations.via, [
          "cheque",
          "daf",
          "stocks",
          "ira_qcd",
          "ach",
          "wire",
        ]),
        // a pledge is listed once its money is recorded
        ne(donations.status, "intent"),
        date_id_keyset(donations.created_at, donations.id, cursor)
      )
    )
    .orderBy(desc(donations.created_at), desc(donations.id))
    .limit(limit + 1);

  const has_more = rows.length > limit;
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];

  return {
    settlements: items,
    has_more,
    next_cursor: has_more
      ? (encode_date_id_cursor(last?.created_at, last?.donation_id) ?? null)
      : null,
  };
};
