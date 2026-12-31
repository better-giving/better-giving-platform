import type { IReg } from "@/reg";
import { wired_without_bank } from "@/reg/schema";

type TPayout = Pick<
  IReg,
  "o_bank_id" | "o_stripe_account_id" | "payout_method"
>;

/** not yet decided, and with the bank account wise returned when it carries
 * one — approval reads it (`$verdict/npo-new.ts`); a stripe-only application,
 * or one set to manual wire with no bank, has none to read. sending a document
 * for signing takes the same, so nobody signs for an application that can't be
 * approved. the detail page's buttons and their prompt's loader all hold to it */
export const is_approvable = (
  reg: TPayout & Pick<IReg, "status">,
  account: object | null
) =>
  reg.status !== "03" &&
  reg.status !== "04" &&
  (account !== null || is_stripe_only(reg) || wired_without_bank(reg));

/** in review with nothing to pay out to. submit needs a bank, an account or
 * manual wire, and a review row's bank is fixed, so its stripe account was
 * disconnected since: the deauthorize webhook clears it on every status but
 * approved */
export const lost_payout = (reg: TPayout & Pick<IReg, "status">) =>
  reg.status === "02" &&
  !reg.o_bank_id &&
  !reg.o_stripe_account_id &&
  !wired_without_bank(reg);

export const is_stripe_only = (reg: TPayout) =>
  !reg.o_bank_id && !!reg.o_stripe_account_id && !wired_without_bank(reg);
