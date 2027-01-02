import { BareIconButton, Popover, SplitDonut } from "@better-giving/ui";
import { to_usd } from "@better-giving/ui/helpers";
import stripe_logo from "@better-giving/ui/payment-logos/stripe.svg";
import { HandCoins, type LucideIcon, PiggyBank, Sprout } from "lucide-react";
import type { IAllocation } from "@/donations";
import { rd2num } from "@/helpers/decimal";
import { routed_label } from "@/stripe-connect/sent";
import { shares } from "./allocation";
import type { TStripePayout } from "./helpers";

export interface IAllocationDetail {
  total: number;
  allocation: IAllocation;
  /** set when the net went to the npo's stripe account */
  stripe_payout?: TStripePayout;
}

interface IBucket {
  acc: keyof IAllocation;
  label: string;
  Icon: LucideIcon;
  icon_cls: string;
}

export interface IAllocationRow extends IBucket {
  pct: number;
  amount: string;
}

const BUCKETS: readonly IBucket[] = [
  {
    acc: "cash",
    label: "Grants",
    Icon: HandCoins,
    icon_cls: "icon-sm text-gray-11",
  },
  {
    acc: "liq",
    label: "Savings",
    Icon: PiggyBank,
    icon_cls: "icon-sm text-warning-subtle-fg",
  },
  {
    acc: "lock",
    label: "Investments",
    Icon: Sprout,
    icon_cls: "icon-sm text-success-subtle-fg",
  },
];

/** non-zero allocation buckets in canonical order with rounded-down USD shares */
export function allocation_rows(
  total: number,
  allocation: IAllocation
): IAllocationRow[] {
  return BUCKETS.flatMap((bucket) => {
    const pct = allocation[bucket.acc];
    if (!(pct > 0)) return [];
    return [
      {
        ...bucket,
        pct,
        amount: to_usd(rd2num(total * (pct / 100)), 2),
      },
    ];
  });
}

/** accessible name for a donation row's allocation detail trigger */
export function allocation_trigger_label(
  total: number,
  allocation: IAllocation,
  stripe_payout?: TStripePayout
): string {
  const net = to_usd(rd2num(total), 2);
  if (stripe_payout) {
    return `Stripe Connect details for ${net}: ${routed_label(stripe_payout)}`;
  }
  const parts = allocation_rows(total, allocation)
    .map((r) => `${r.label} ${r.pct}%`)
    .join(", ");
  return `Allocation details for ${net}: ${parts}`;
}

export function AllocationDetailContent({
  total,
  allocation,
  stripe_payout,
}: IAllocationDetail) {
  if (stripe_payout) {
    return (
      <div>
        <div className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-2 text-sm text-gray-12 whitespace-nowrap">
            <img
              src={stripe_logo}
              alt=""
              aria-hidden="true"
              className="block icon-sm"
            />
            Stripe Connect
          </span>
          <span className="figures text-right text-sm font-semibold text-gray-12 whitespace-nowrap">
            {to_usd(rd2num(total), 2)}
          </span>
        </div>
        <p className="mt-1 text-xs text-gray-11">
          {routed_label(stripe_payout)}
        </p>
      </div>
    );
  }

  const rows = allocation_rows(total, allocation);
  return (
    <dl className="grid grid-cols-[minmax(0,max-content)_max-content_max-content] gap-y-2">
      {rows.map((r) => (
        <div
          key={r.acc}
          className="col-span-full grid grid-cols-subgrid items-center"
        >
          <dt className="flex items-center gap-2 text-sm text-gray-12 whitespace-nowrap">
            <r.Icon aria-hidden="true" className={r.icon_cls} />
            {r.label}
          </dt>
          <dd className="pl-4 text-right figures text-xs text-gray-11 whitespace-nowrap">
            {r.pct}%
          </dd>
          <dd className="pl-3 text-right figures text-sm font-semibold text-gray-12 whitespace-nowrap">
            {r.amount}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function AllocationPopover({
  total,
  allocation,
  stripe_payout,
}: IAllocationDetail) {
  return (
    <Popover
      aria-label={
        stripe_payout ? "Stripe Connect routing" : "Allocation breakdown"
      }
      trigger={
        <BareIconButton
          aria-label={allocation_trigger_label(
            total,
            allocation,
            stripe_payout
          )}
          icon={
            stripe_payout ? (
              <img
                src={stripe_logo}
                alt=""
                aria-hidden="true"
                className="block size-full"
              />
            ) : (
              <SplitDonut shares={shares(allocation)} />
            )
          }
          size="xs-plus"
          tip={false}
        />
      }
    >
      <AllocationDetailContent
        total={total}
        allocation={allocation}
        stripe_payout={stripe_payout}
      />
    </Popover>
  );
}
