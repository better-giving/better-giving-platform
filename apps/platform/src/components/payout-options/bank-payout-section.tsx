import { Button, EmptyState } from "@better-giving/ui";
import { Landmark, Plus } from "lucide-react";
import { type ReactNode, useId } from "react";
import type { TConnectStatus } from "@/stripe-connect/readiness";
import { BANK_PAYOUT_SENTENCE, BY_HAND_PAYOUT_SENTENCE } from "./rows";

export interface IBankPayoutSection {
  /** the wire instructions block, under the intro line and above the table;
   *  absent while none is saved */
  details?: ReactNode;
  /** the bank accounts table; absent while none is on file */
  table?: ReactNode;
  /** a default bank is on file and takes payouts. a non-empty table alone
   *  doesn't mean so: it lists rejected and under-review accounts too */
  has_bank: boolean;
  /** the nonprofit's Stripe account */
  stripe_status: TConnectStatus;
  /** the held-money card shows above, carrying its own Add bank account, so
   *  the page keeps one primary button */
  holds_money: boolean;
  /** a bank account is filed and under review: the section says so and asks
   *  for no other */
  bank_pending?: boolean;
  /** staff send this nonprofit's payouts by hand, on no schedule */
  by_hand?: boolean;
  /** the add-bank page, through the router */
  add_href: string;
  /** outer placement only — margin, grid placement */
  classes?: string;
}

/** Banking's bank payout section: what it does, the accounts, the way to add
 *  one */
export function BankPayoutSection({
  details,
  table,
  has_bank,
  stripe_status,
  holds_money,
  bank_pending = false,
  by_hand = false,
  add_href,
  classes = "",
}: IBankPayoutSection) {
  const heading_id = useId();
  // staff wire a by_hand org's payouts, so it needs no bank account unless a
  // bank table is on file; the add button and empty state keep their own gates
  const needs_bank = !by_hand || !!table;
  // only a ready account takes card, bank and wallet donations off the bank;
  // before ready (incomplete, pending) they wait for a bank like everything else
  const stripe_ready = stripe_status === "ready";
  return (
    <section aria-labelledby={heading_id} className={`${classes} grid gap-3`}>
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div className="grid gap-1">
          <h2 id={heading_id} className="text-lg font-semibold">
            Bank payout
          </h2>
          <p className="text-sm text-gray-11 max-w-3xl">
            {by_hand ? BY_HAND_PAYOUT_SENTENCE : BANK_PAYOUT_SENTENCE}
            {!by_hand && has_bank && stripe_ready && (
              <>
                {" "}
                Everything except card, bank and wallet donations pays out here.
              </>
            )}
            {bank_pending && (
              <>
                {" "}
                Your bank account is under review.
                {!by_hand && " Bank payouts start once it's approved."}
              </>
            )}
          </p>
        </div>
        {!holds_money && !bank_pending && needs_bank && (
          <Button variant="primary" to={add_href} classes="md:shrink-0">
            <Plus aria-hidden className="mr-2 icon-md" />
            <span className="whitespace-nowrap">Add bank account</span>
          </Button>
        )}
      </div>

      {details && <div className="min-w-0 pt-1">{details}</div>}
      {table}
      {!table && needs_bank && (
        <div className="card">
          <EmptyState
            heading="No bank account yet"
            icon={<Landmark className="icon-xl" />}
          >
            {empty_line(stripe_ready, holds_money)}
          </EmptyState>
        </div>
      )}
    </section>
  );
}

const empty_line = (stripe_ready: boolean, holds_money: boolean) => {
  if (stripe_ready)
    return holds_money
      ? "Add one to release held money and have everything else pay out to your bank."
      : "Only card, bank and wallet donations go to Stripe. Add a bank account to have everything else paid out.";
  return holds_money
    ? "Add one to release held money and get everything paid out to your bank."
    : "Add one to get everything paid out to your bank.";
};
