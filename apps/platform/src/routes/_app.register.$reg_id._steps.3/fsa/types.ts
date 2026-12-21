import type { FileSpec } from "@better-giving/ui";
import { fileOutput } from "@better-giving/ui/helpers";
import * as v from "valibot";
import type { IReg } from "@/reg";
import { fsa_docs_fv } from "@/reg/schema";

export interface Props {
  reg: IReg;
}

export const fileSpec: FileSpec = {
  mbLimit: 4,
  mimeTypes: ["image/jpeg", "image/png", "application/pdf", "image/webp"],
};

/** the grantee's entity types the u.s. paths choose from; `other` types its
 * own, as entity types differ by country */
export const us_entity_types = [
  "Nonprofit corporation",
  "Unincorporated association",
  "Individual",
  "Limited liability company",
  "Trust",
];

/** every path answers these; `o_legal_entity_type` is required by
 * `fsa_docs_fv` itself */
const answered = [
  "o_legal_name",
  "o_jurisdiction",
  "o_project_name",
  "o_project_purpose",
  "o_project_activities",
  "o_project_locations",
  "o_results_publication",
] as const;

/** budget and people, which path b carries over from its project step */
const typed = ["o_project_budget_summary", "o_project_individuals"] as const;

const fv = v.object({
  ...fsa_docs_fv.entries,
  proof_of_identity: v.optional(v.string()),
  proof_of_reg: v.optional(v.string()),
});

export interface FV extends v.InferOutput<typeof fv> {}

/** what the agreement requires of each org type */
export const schema_of = (o_type: IReg["o_type"]): v.GenericSchema<FV> => {
  if (o_type === "us-model-c") return v.required(fv, answered);
  if (o_type === "us-npo-no-irs-letter") {
    return v.required(fv, [...answered, ...typed]);
  }
  return v.object({
    ...v.required(fv, [...answered, ...typed, "o_registration_number"]).entries,
    proof_of_identity: fileOutput({ required: true }),
    proof_of_reg: fileOutput({ required: true }),
  });
};
