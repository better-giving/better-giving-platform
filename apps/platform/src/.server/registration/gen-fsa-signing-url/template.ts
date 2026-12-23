import { anvil } from "$/env";

/** the anvil template every new signing packet is cast from: the 2026
 * agreement when it is configured, the default template otherwise. */
export const fsa_template_eid = (): string => {
  const eid = anvil.fsa_2026_template_id ?? anvil.fsa_template_id;
  if (!eid) throw new Error("ANVIL_FSA_TEMPLATE_ID is not set");
  return eid;
};

/** whether a template takes the 2026 fill fields */
export const is_2026_fsa_template = (template_eid: string): boolean =>
  template_eid === anvil.fsa_2026_template_id;
