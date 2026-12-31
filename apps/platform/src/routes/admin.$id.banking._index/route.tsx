import { href } from "react-router";
import {
  BankPayoutSection,
  HeldMoneyCard,
  is_linked,
} from "#/components/payout-options";
import { StripeConnectCard } from "#/components/stripe-connect/connect-card";
import { use_strip_connect_params } from "#/hooks/use-strip-connect-params";
import { admin_page_meta } from "#/routes/admin.$id/page-meta";
import type { Route } from "./+types/route";
import { Table } from "./table";
import { WireDetails } from "./wire-details";

export { loader } from "./api";
// Wire details depend on the signed-in role even at the same URL.
export const headers: Route.HeadersFunction = () => ({
  "Cache-Control": "private, no-store",
});

export { ErrorBoundary } from "#/components/error";
export const meta: Route.MetaFunction = ({ matches }) =>
  admin_page_meta("Banking", matches);

export default function Page({ loaderData, params }: Route.ComponentProps) {
  const { methods, stripe, has_bank, bank_pending, by_hand, held, wire } =
    loaderData;
  use_strip_connect_params(!!stripe.notice);
  const stripe_linked = is_linked(stripe.status);
  const holds_money = !!held && held.total > 0;

  return (
    <div className="grid gap-8 content-start px-4 py-4 md:px-10 md:py-8 max-w-[1400px]">
      <h1 className="sr-only">Banking</h1>
      {holds_money && held && (
        <HeldMoneyCard
          held={held}
          rails={stripe_linked ? "stripe" : "none"}
          bank_pending={bank_pending}
          add_bank_href="new"
          connect_href={stripe.start_href}
        />
      )}

      <BankPayoutSection
        details={wire ? <WireDetails wire={wire} /> : undefined}
        table={
          methods.length > 0 ? (
            <div className="table-scroll">
              <Table methods={methods} />
            </div>
          ) : undefined
        }
        has_bank={has_bank}
        stripe_status={stripe.status}
        holds_money={holds_money}
        bank_pending={bank_pending}
        by_hand={by_hand}
        add_href="new"
      />

      <StripeConnectCard
        {...stripe}
        // a wire sent by hand reaches a bank with none on file here
        has_bank={has_bank || by_hand}
        bank_pending={bank_pending}
        holds_money={holds_money}
        payouts_href={href("/admin/:id/dashboard/payouts", { id: params.id })}
      />
    </div>
  );
}
