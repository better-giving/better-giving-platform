import type { IReg } from "@/reg";
import { anvil } from "$/env";

/** the anvil template a registration's agreement is cast from. the first
 * packet stores it on the row and every later packet reuses it, so a config
 * change never moves a signer to another agreement mid-application. */
export const fsa_template_eid = (
  reg: Pick<IReg, "o_fsa_template_eid">
): string => {
  if (reg.o_fsa_template_eid) return reg.o_fsa_template_eid;
  // switch point for the December 2026 agreement: once its fill fields exist,
  // a new signer takes `anvil.fsa_2026_template_id` here. a row with no stored
  // template that already started on the 2024 agreement keeps it.
  const eid = anvil.fsa_template_id;
  if (!eid) throw new Error("ANVIL_FSA_TEMPLATE_ID is not set");
  return eid;
};
