/** the event types the contract names; a pure list, so the OpenAPI document
 * can read it without loading the queue client */
export const EVENT_TYPES = [
  "payment.settled",
  "payment.updated",
  "payment.failed",
  "payment.expired",
  "payment.refunded",
  "payment.refund_failed",
  "payment.disputed",
  "payment.dispute_closed",
  "recurring.charged",
  "recurring.failed",
  "recurring.ended",
  "payout.settled",
  "payout.returned",
  "availability.changed",
  "balance.credited",
  "balance.moved",
  "balance.withdrawn",
  "balance.refunded",
  "balance.adjusted",
  "balance.marked",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];
