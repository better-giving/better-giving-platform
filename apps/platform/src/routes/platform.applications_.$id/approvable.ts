import type { IReg } from "@/reg";
import { has_wire, is_wired } from "@/reg/schema";

type TPayout = Pick<
  IReg,
  "o_bank_id" | "o_stripe_account_id" | "payout_method" | "wire_confirmed_at"
>;

/** not yet decided, and with a payout on file: the bank account wise returned
 * when it carries one — approval reads it (`$verdict/npo-new.ts`) — a stripe
 * account alone, or the bank details confirmed for a manual wire. sending a
 * document for signing takes the same, so nobody signs for an application that
 * can't be approved. the detail page's buttons and their prompt's loader all
 * hold to it */
export const is_approvable = (
  reg: TPayout & Pick<IReg, "status">,
  account: object | null
) =>
  reg.status !== "03" &&
  reg.status !== "04" &&
  (is_wired(reg) ? has_wire(reg) : account !== null || is_stripe_only(reg));

/** in review with nothing to pay out to. submit needs a bank, an account or a
 * confirmed wire, and a review row's bank is fixed, so its stripe account was
 * disconnected since: the deauthorize webhook clears it on every status but
 * approved */
export const lost_payout = (reg: TPayout & Pick<IReg, "status">) =>
  reg.status === "02" &&
  !reg.o_bank_id &&
  !reg.o_stripe_account_id &&
  !is_wired(reg);

export const is_stripe_only = (reg: TPayout) =>
  !reg.o_bank_id && !!reg.o_stripe_account_id && !is_wired(reg);
