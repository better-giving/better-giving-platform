import { Badge } from "@better-giving/ui";
import type { ReactNode } from "react";
import { useId } from "react";
import {
  type TConnectIneligibility,
  TRANSFER_COUNTRIES_COPY,
} from "@/stripe-connect/eligibility";

export interface IBankRequired {
  /** why Stripe is out: the bank is then badged Required. absent when
   *  Stripe isn't offered at all (routing off): no badge, and the note says
   *  nothing about Stripe */
  ineligible?: TConnectIneligibility;
  /** the bank form, with its own Back and Submit */
  children: ReactNode;
  /** outer placement only — margin, grid placement */
  classes?: string;
}

const reasons = (i: TConnectIneligibility) =>
  i.reason === "fiscal_sponsored"
    ? "Stripe isn't available to fiscally sponsored nonprofits."
    : `Stripe isn't available for nonprofits headquartered in ${i.hq_country}. We can send card, bank and wallet donations to a Stripe account for nonprofits headquartered in ${TRANSFER_COUNTRIES_COPY}.`;

/** registration step 4 when the bank payout is the only way to get paid:
 *  for a nonprofit that can't use Stripe, or while Stripe isn't offered */
export function BankRequired({
  ineligible,
  children,
  classes = "",
}: IBankRequired) {
  const heading_id = useId();
  return (
    <div className={`${classes} grid gap-6 content-start`}>
      <section aria-labelledby={heading_id} className="grid gap-3">
        <div className="flex items-center gap-2">
          <h2 id={heading_id} className="text-xl">
            Set up your bank payout
          </h2>
          {ineligible && <Badge variant="primary">Required</Badge>}
        </div>
        {/* only why the bank is required: how payouts work is told once a
            bank is saved, not while the applicant is filling in the form */}
        {ineligible && (
          <p className="rounded bg-panel px-4 py-3 text-sm">
            {reasons(ineligible)}
          </p>
        )}
      </section>
      {children}
    </div>
  );
}
