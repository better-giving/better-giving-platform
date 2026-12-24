import type { FileSpec } from "@better-giving/ui";
import * as v from "valibot";
import type { IReg } from "@/reg";
import { fsa_docs_fv } from "@/reg/schema";

export interface Props {
  reg: IReg;
}

/** the international form's documents */
export const fileSpec: FileSpec = {
  mbLimit: 4,
  mimeTypes: ["image/jpeg", "image/png", "application/pdf", "image/webp"],
};

/** both u.s. paths answer these; `o_legal_entity_type` is required by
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

export interface FV extends v.InferOutput<typeof fsa_docs_fv> {}

/** what the agreement requires of each u.s. path */
export const schema_of = (o_type: IReg["o_type"]): v.GenericSchema<FV> =>
  o_type === "us-model-c"
    ? v.required(fsa_docs_fv, answered)
    : v.required(fsa_docs_fv, [...answered, ...typed]);
