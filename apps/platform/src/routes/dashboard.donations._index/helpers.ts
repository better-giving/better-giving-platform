import type { TStatus } from "@/donations";
import { via_name } from "@/donations/helpers";
import type { IUserDonation } from "$/pg/queries/donation";

export interface IRow {
  id: string;
  date: string;
  status: TStatus;
  /** see `IUserDonation.dist_status` */
  dist_status?: IUserDonation["dist_status"];
  currency: string;
  /** null for a gift pledged in shares: it has no price until it is settled */
  amount: number | null;
  usd_value: number | null;
  payment_method: string;
  frequency: string;
  recipient_id: string;
  recipient_name: string;
  recipient_type: "npo" | "fund";
  program_id?: string;
  program_name?: string;
  via_id: string;
  via_extra?: string;
}

const amounts = (x: IUserDonation): Pick<IRow, "amount" | "usd_value"> => {
  if (x.status === "intent" && !x.amount_base)
    return { amount: null, usd_value: null };
  return {
    amount: x.amount_base,
    usd_value: x.upusd > 0 ? x.amount_base / x.upusd : 0,
  };
};

export const to_row = (x: IUserDonation): IRow => ({
  id: x.id,
  date: new Date(x.created_at).toLocaleDateString(),
  status: x.status as TStatus,
  dist_status: x.dist_status,
  currency: x.currency,
  ...amounts(x),
  recipient_id: x.recipient_id,
  recipient_name: x.recipient_name,
  recipient_type: x.recipient_type,
  payment_method: via_name(x.via),
  frequency: x.frequency,
  program_id: x.program_id ?? undefined,
  program_name: x.program_name ?? undefined,
  via_id: x.via,
  // Only unfinished payments use this to resume checkout. A settled bank
  // transfer carries Finance's reconciliation reference here.
  via_extra: x.status === "intent" ? (x.via_extra ?? undefined) : undefined,
});

/** human-readable status labels */
const status_labels: Record<TStatus, string> = {
  created: "Created",
  intent: "Awaiting payment",
  expired: "Expired",
  confirmed: "Confirmed",
  settled: "Settled",
  failed: "Failed",
  refunded: "Refunded",
  refunded_loss: "Refunded",
  cancelled: "Cancelled",
};

export function status_label(s: TStatus): string {
  return status_labels[s] ?? s;
}

const status_text_colors: Record<TStatus, string> = {
  settled: "text-success-subtle-fg",
  refunded: "text-destructive-subtle-fg",
  intent: "text-warning-subtle-fg",
  confirmed: "text-primary",
  created: "text-gray-11",
  expired: "text-gray-11",
  failed: "text-destructive-subtle-fg",
  refunded_loss: "text-destructive-subtle-fg",
  cancelled: "text-gray-11",
};

export function status_text_color(s: TStatus): string {
  return status_text_colors[s] ?? "text-gray-11";
}
