import { valibotResolver } from "@hookform/resolvers/valibot";
import { useController, useForm } from "react-hook-form";
import { entity_types } from "@/reg/schema";
import { type FV, type Props, schema_of } from "./types";

export const use_rhf = ({ reg }: Props) => {
  const path_a = reg.o_type === "us-npo-no-irs-letter";
  const model_c = reg.o_type === "us-model-c";
  const types = entity_types(reg);
  // an answer the row can't take any more is asked again
  const saved_type = types.find((t) => t === reg.o_legal_entity_type);
  const init: FV = {
    o_legal_name: reg.o_legal_name || reg.o_name || "",
    o_legal_entity_type: saved_type ?? (types.length === 1 ? types[0] : ""),
    o_jurisdiction:
      reg.o_jurisdiction || (path_a ? reg.o_incorporation_state : "") || "",
    o_registration_number: reg.o_registration_number ?? "",
    o_project_name: reg.o_project_name ?? "",
    o_project_purpose: reg.o_project_purpose ?? "",
    o_project_activities: reg.o_project_activities ?? "",
    o_project_locations: reg.o_project_locations ?? "",
    // path b's come from its project step, so its form holds none
    o_project_budget_summary: model_c
      ? undefined
      : (reg.o_project_budget_summary ?? ""),
    o_project_individuals: model_c
      ? undefined
      : (reg.o_project_individuals ?? ""),
    o_results_publication: reg.o_results_publication ?? "",
  };

  const {
    control,
    handleSubmit,
    formState: { errors, isDirty },
    register,
  } = useForm<FV>({
    resolver: valibotResolver(schema_of(reg.o_type)),
    defaultValues: init,
  });

  const { field: entity_type } = useController({
    control,
    name: "o_legal_entity_type",
  });
  const { field: jurisdiction } = useController({
    control,
    name: "o_jurisdiction",
  });

  return {
    register,
    handleSubmit,
    errors,
    isDirty,
    entity_type,
    entity_types: types,
    jurisdiction,
  };
};
