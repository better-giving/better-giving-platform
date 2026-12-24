import { CHARGED_BACK } from "@/payouts/wise-path";
import type { IReturnHold } from "./resend-returned";

export interface IHoldFlags {
  /** a transfer holds this npo's payouts (any hold; `bounce_hold` says it is a bounce) */
  return_hold: boolean;
  /** the hold is a bounced transfer (not a returned one) */
  bounce_hold: boolean;
  /** the hold is a transfer charged back for good: the amount and date it went out; null for any other hold or none */
  charged_back: { amount: number; date: string } | null;
  /** the hold is a transfer that came back with its payouts' ownership
   * unclear: nothing credited yet; null for any other hold or none */
  awaiting_repair: { amount: number; date: string } | null;
}

/** how the dashboard reads a return hold (`npo_return_hold`) */
export const hold_flags = (hold: IReturnHold | null): IHoldFlags => ({
  return_hold: hold !== null,
  bounce_hold: hold?.status === "bounced",
  charged_back:
    hold?.status === "bounced" && hold.wise_state === CHARGED_BACK
      ? { amount: hold.amount, date: hold.date }
      : null,
  awaiting_repair:
    hold?.status === "awaiting_repair"
      ? { amount: hold.amount, date: hold.date }
      : null,
});
