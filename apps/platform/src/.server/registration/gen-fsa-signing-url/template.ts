import type { IReg } from "@/reg";
import { anvil } from "$/env";

/** the anvil template a registration's agreement is cast from. the first
 * packet stores it on the row and every later packet reuses it, so a config
 * change never moves a signer to another agreement mid-application. a row
 * with no stored template and no packet takes the 2026 agreement when it
 * is configured; one with a packet and none stored keeps the 2024
 * template. */
export const fsa_template_eid = (
  reg: Pick<IReg, "o_fsa_template_eid" | "o_fsa_signing_url" | "o_fsa_doc_eid">
): string => {
  if (reg.o_fsa_template_eid) return reg.o_fsa_template_eid;
  const has_packet = !!(reg.o_fsa_signing_url || reg.o_fsa_doc_eid);
  if (anvil.fsa_2026_template_id && !has_packet) {
    return anvil.fsa_2026_template_id;
  }
  const eid = anvil.fsa_template_id;
  if (!eid) throw new Error("ANVIL_FSA_TEMPLATE_ID is not set");
  return eid;
};

/** whether a template takes the 2026 fill fields: the configured 2026
 * template does, and the configured default template takes the 2024
 * fields. with both configured they are the whole live set, so any other
 * eid takes the 2024 fields; with no 2026 template configured, a
 * non-default eid takes the 2026 fields. */
export const is_2026_fsa_template = (template_eid: string): boolean => {
  if (template_eid === anvil.fsa_2026_template_id) return true;
  if (template_eid === anvil.fsa_template_id) return false;
  return !anvil.fsa_2026_template_id;
};
