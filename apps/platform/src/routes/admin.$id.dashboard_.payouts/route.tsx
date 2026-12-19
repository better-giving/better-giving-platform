import { useId } from "react";
import { href, useSearchParams } from "react-router";
import { CacheRoute, createClientLoaderCache } from "remix-client-cache";
import { admin_ctx } from "#/.server/auth";
import { NestedHeader } from "#/components/nested-header";
import { BANK_PAYOUT_LEAD, PayoutsHeldCard } from "#/components/payout-options";
import { use_table } from "#/hooks/use-table";
import { use_admin_data } from "#/pages/admin/use-admin-data";
import { admin_page_meta } from "#/routes/admin.$id/page-meta";
import { search } from "@/helpers/https";
import { connect_start_href } from "@/stripe-connect/card-data";
import { payouts_page } from "$/payouts/payouts-page";
import type { Route } from "./+types/route";
import { PayoutsTable } from "./common/payouts-table";
import { SentToStripe, stripe_link, WhereMoneyShows } from "./sent";

export const loader = async (x: Route.LoaderArgs) => {
  const { next } = search(x.url);
  const id = x.context.get(admin_ctx);
  const { page, sent, held, has_bank, bank_pending } = await payouts_page(id, {
    next,
    limit: 5,
  });
  // one shape either way: a load-more reads only the next payout page, and a
  // missing `sent` on that branch is what collapsed the list's type
  if (next) return { ...page, sent: null, held: null, has_bank, bank_pending };
  return {
    ...page,
    sent,
    held: held && {
      ...held,
      bank_pending,
      connect_href: connect_start_href({ kind: "npo", npo_id: id }),
    },
    has_bank,
    bank_pending,
  };
};

export const clientLoader = createClientLoaderCache<Route.ClientLoaderArgs>();

export const meta: Route.MetaFunction = ({ matches }) =>
  admin_page_meta("Payouts", matches, "Grant items");

export default CacheRoute(Page);
function Page({ loaderData: page1, params }: Route.ComponentProps) {
  const [search] = useSearchParams();
  // a hosted nonprofit's landing is named Payouts, so this page takes the name
  // of the list it opens
  const hosted = !!use_admin_data()?.site_menu;
  const { node } = use_table({
    page1,
    table: (x) => <PayoutsTable {...x} />,
    gen_loader: (load, next) => () => {
      const p = new URLSearchParams(search);
      if (next) p.set("next", next);
      load(`?${p.toString()}`);
    },
  });
  const { sent, held, has_bank, bank_pending } = page1;
  const payouts_heading_id = useId();
  // the bank table's empty row is this page's only content off Connect, and
  // where card, bank and wallet donations land once they stop routing. beside a
  // live stripe list it would still say nothing was paid after a transfer
  const show_bank =
    (!sent?.on_stripe && !(held && held.money.total > 0)) ||
    page1.items.length > 0;

  return (
    <div className="grid gap-6 content-start px-4 py-4 md:px-10 md:py-8">
      <NestedHeader
        parents={[
          {
            label: hosted ? "Payouts" : "Dashboard",
            to: href("/admin/:id/dashboard", { id: params.id }),
          },
        ]}
        title={hosted ? "Grant items" : "Payouts"}
      />
      {held && (
        <PayoutsHeldCard
          held={held.money}
          rails={held.rails}
          bank_pending={held.bank_pending}
          add_bank_href={href("/admin/:id/banking/new", { id: params.id })}
          connect_href={held.connect_href}
        />
      )}
      {sent && show_bank && (
        <WhereMoneyShows
          link={stripe_link(sent)}
          has_bank={has_bank}
          bank_pending={bank_pending}
        />
      )}
      {sent && (
        <SentToStripe
          sent={sent}
          has_bank={has_bank}
          bank_pending={bank_pending}
        />
      )}
      {show_bank && sent && (
        <section aria-labelledby={payouts_heading_id} className="grid gap-3">
          <div className="grid gap-1">
            <h2 id={payouts_heading_id} className="font-bold text-lg">
              Payouts
            </h2>
            {/* without a bank, WhereMoneyShows above says new donations wait */}
            {has_bank && (
              <p className="text-sm text-gray-11 max-w-3xl">
                {BANK_PAYOUT_LEAD}
              </p>
            )}
          </div>
          {node}
        </section>
      )}
      {show_bank && !sent && node}
    </div>
  );
}
