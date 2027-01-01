import { eq } from "drizzle-orm";
import { admin_ctx, user_ctx } from "#/.server/auth";
import type { IBapp } from "@/banking";
import type { IHeldMoney } from "@/payouts";
import { stripe_standing } from "@/payouts/payout-to";
import {
  connect_notice,
  connect_start_href,
  type IConnectCardData,
} from "@/stripe-connect/card-data";
import { held_money_net } from "$/payouts/held-net";
import { db } from "$/pg/db";
import {
  npo_bapp_in_review,
  npo_bapps,
  npo_default_bapp,
} from "$/pg/queries/banking";
import { type INpo, npo_get } from "$/pg/queries/npo";
import { npo_wire_details } from "$/pg/schema/payout";
import { connect_card_status } from "$/stripe-connect/card-status";
import type { Route } from "./+types/route";

export interface IWireDetails {
  staff: boolean;
  account_holder: string;
  account_number: string;
  currency: string;
  bank_name: string;
  holder_address: string | null;
  bank_address: string | null;
  swift_bic: string | null;
  routing_number: string | null;
  intermediary_bank: string | null;
  note?: string | null;
}

export interface LoaderData {
  wire: IWireDetails | null;
  methods: IBapp[];
  stripe: IConnectCardData;
  /** a default bank is on file: everything not routed to stripe pays out */
  has_bank: boolean;
  /** no default bank, and one filed waits for review */
  bank_pending: boolean;
  /** staff send its payouts by hand, on no schedule */
  by_hand: boolean;
  /** what waits for a bank, once stripe stands in for one. null beside a
   * bank or payouts by hand, and wherever `stripe_standing` is: the held card
   * speaks of stripe */
  held: IHeldMoney | null;
}

export const loader = async (x: Route.LoaderArgs) => {
  const id = x.context.get(admin_ctx);

  const [page, npo, bank, in_review] = await Promise.all([
    npo_bapps(id),
    npo_get(id),
    npo_default_bapp(id),
    npo_bapp_in_review(id),
  ]);
  const stripe: IConnectCardData = {
    start_href: connect_start_href({ kind: "npo", npo_id: id }),
    ...(await stripe_of(npo, x.url)),
  };
  const by_hand = npo?.payout_method === "manual_wire";
  const held_for = !bank && !by_hand && stripe_standing(npo);
  return {
    wire: by_hand
      ? await wire_details(id, x.context.get(user_ctx).role === "admin")
      : null,
    methods: page.items,
    stripe,
    has_bank: !!bank,
    bank_pending: !bank && in_review,
    by_hand,
    held: held_for ? await held_money_net(db, id) : null,
  } satisfies LoaderData;
};

async function wire_details(
  npo_id: number,
  staff: boolean
): Promise<IWireDetails | null> {
  const t = npo_wire_details;
  const [details] = await db
    .select({
      account_holder: t.account_holder,
      account_number: t.account_number,
      currency: t.currency,
      bank_name: t.bank_name,
      holder_address: t.holder_address,
      bank_address: t.bank_address,
      swift_bic: t.swift_bic,
      routing_number: t.routing_number,
      intermediary_bank: t.intermediary_bank,
      ...(staff ? { note: t.note } : {}),
    })
    .from(t)
    .where(eq(t.npo_id, npo_id));
  if (!details) return null;
  if (staff) return { ...details, staff };
  const number = details.account_number.replace(/[\s-]/g, "");
  return {
    ...details,
    staff,
    account_number:
      number.length > 4 ? `Ending in ${number.slice(-4)}` : "On file",
  };
}

type TStripePart = Pick<IConnectCardData, "status" | "notice" | "ineligible">;

async function stripe_of(
  npo: INpo | undefined,
  url: URL
): Promise<TStripePart> {
  const card = await connect_card_status(npo);
  // an ineligible card offers nothing, so no notice shows
  return card.ineligible ? card : { ...card, notice: connect_notice(url) };
}
