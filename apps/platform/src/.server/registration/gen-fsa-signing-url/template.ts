import { fs_details_type, type TOrgType } from "@/reg/schema";
import { anvil } from "$/env";

export const us_fsa_template_eid = () => {
  const eid = anvil.fsa_2026_template_id;
  return eid && eid !== anvil.fsa_template_id ? eid : undefined;
};

export const fsa_template_eid = (type: TOrgType | undefined) => {
  if (fs_details_type(type)) return us_fsa_template_eid();
  const eid = anvil.fsa_template_id;
  if (!eid) throw new Error("ANVIL_FSA_TEMPLATE_ID is not set");
  return eid;
};

/** whether a template takes the 2026 fill fields */
export const is_2026_fsa_template = (template_eid: string): boolean =>
  template_eid === us_fsa_template_eid();
