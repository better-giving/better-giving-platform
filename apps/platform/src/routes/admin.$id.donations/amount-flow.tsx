import {
  CreditCardIcon,
  HandCoins,
  type LucideIcon,
  MoveRight,
  PiggyBankIcon,
  SproutIcon,
} from "lucide-react";
import type { IAllocation } from "@/donations";
import { humanize } from "@/helpers/decimal";
import { routed_label } from "@/stripe-connect/sent";
import type { TStripePayout } from "./helpers";

interface Props {
  total: number;
  allocation: IAllocation;
  /** set when the net went to the npo's stripe account, which then stands
   * in for the allocation */
  stripe_payout?: TStripePayout;
}

interface Desc {
  Icon: LucideIcon;
  text: string;
}

type Acc = keyof IAllocation;

type DescMap = { [acc in Acc]: Desc };
const desc_map: DescMap = {
  cash: { Icon: HandCoins, text: "Grant" },
  liq: {
    Icon: PiggyBankIcon,
    text: "Savings",
  },
  lock: {
    Icon: SproutIcon,
    text: "Investments",
  },
};

export function AmountFlow({ total, allocation, stripe_payout }: Props) {
  const branches = stripe_payout
    ? [
        {
          Icon: CreditCardIcon,
          text: routed_label(stripe_payout),
          amount: total,
        },
      ]
    : (Object.entries(allocation) as [Acc, number][])
        .filter(([, v]) => v > 0)
        .map(([k]) => ({
          ...desc_map[k],
          amount: total * (allocation[k] / 100),
        }));

  return (
    <div className="flex items-center gap-2">
      <MoveRight aria-hidden className="icon-xs" />

      <div className="flex flex-col gap-1">
        {branches.map((item, index) => (
          <div key={index} className="flex items-center gap-x-1">
            <item.Icon aria-hidden className="icon-xs" />
            <div className="text-sm shrink-0">${humanize(item.amount)}</div>
            {item.text && (
              <div className="text-xs text-gray-11 whitespace-nowrap">
                - {item.text}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
