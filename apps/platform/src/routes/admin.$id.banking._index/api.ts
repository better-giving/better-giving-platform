import { admin_ctx } from "#/.server/auth";
import type { IBapp } from "@/banking";
import type { IHeldMoney } from "@/payouts";
import { stripe_standing } from "@/payouts/payout-to";
import {
  connect_notice,
  connect_start_href,
  type IConnectCardData,
} from "@/stripe-connect/card-data";
import { stripe as stripe_env } from "$/env";
import { held_money_net } from "$/payouts/held-net";
import { db } from "$/pg/db";
import {
  npo_bapp_in_review,
  npo_bapps,
  npo_default_bapp,
} from "$/pg/queries/banking";
import { type INpo, npo_get } from "$/pg/queries/npo";
import { connect_card_status } from "$/stripe-connect/card-status";
import type { Route } from "./+types/route";

export interface LoaderData {
  methods: IBapp[];
  stripe: IConnectCardData;
  connect_routing: boolean;
  /** a default bank is on file: everything not routed to stripe pays out */
  has_bank: boolean;
  /** no default bank, and one filed waits for review */
  bank_pending: boolean;
  /** staff send its payouts by hand, on no schedule */
  by_hand: boolean;
  /** what waits for a bank, once stripe stands in for one. null beside a
   * bank, and wherever `stripe_standing` is: the held card speaks of stripe */
  held: IHeldMoney | null;
}

export const loader = async (x: Route.LoaderArgs) => {
  const id = x.context.get(admin_ctx);
  const connect_routing = stripe_env.connect_routing;

  const [page, npo, bank, in_review] = await Promise.all([
    npo_bapps(id),
    npo_get(id),
    npo_default_bapp(id),
    npo_bapp_in_review(id),
  ]);
  const stripe: IConnectCardData = {
    status: "not_connected",
    start_href: connect_start_href({ kind: "npo", npo_id: id }),
    ...(connect_routing && (await stripe_of(npo, x.url))),
  };
  const held_for = !bank && stripe_standing(npo, connect_routing);
  return {
    methods: page.items,
    stripe,
    connect_routing,
    has_bank: !!bank,
    bank_pending: !bank && in_review,
    by_hand: npo?.payout_method === "manual_wire",
    held: held_for ? await held_money_net(db, id) : null,
  } satisfies LoaderData;
};

type TStripePart = Pick<IConnectCardData, "status" | "notice" | "ineligible">;

async function stripe_of(
  npo: INpo | undefined,
  url: URL
): Promise<TStripePart> {
  const card = await connect_card_status(npo);
  // an ineligible card offers nothing, so no notice shows
  return card.ineligible ? card : { ...card, notice: connect_notice(url) };
}
