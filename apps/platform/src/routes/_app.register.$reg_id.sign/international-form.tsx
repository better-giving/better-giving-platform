import { Field, Form as Frm } from "@better-giving/ui";
import { valibotResolver } from "@hookform/resolvers/valibot";
import { useForm } from "react-hook-form";
import * as v from "valibot";
import type { IReg } from "@/reg";
import { fsa_docs_fv } from "@/reg/schema";
import { SignActions, use_sign } from "./sign-actions";

const schema = v.object({
  o_legal_entity_type: fsa_docs_fv.entries.o_legal_entity_type,
  o_project_description: v.unwrap(fsa_docs_fv.entries.o_project_description),
});

interface FV extends v.InferOutput<typeof schema> {}

interface IInternationalForm {
  reg: IReg;
}

/** the agreement of an applicant outside the u.s. */
export function InternationalForm({ reg }: IInternationalForm) {
  const {
    handleSubmit,
    formState: { errors, isDirty },
    register,
  } = useForm<FV>({
    resolver: valibotResolver(schema),
    defaultValues: {
      o_legal_entity_type: reg.o_legal_entity_type ?? "",
      o_project_description: reg.o_project_description ?? "",
    },
  });
  const { send, pending, refusal } = use_sign(reg);

  return (
    <Frm
      noValidate
      className="grid gap-6 mt-8"
      onSubmit={handleSubmit((fv) => send(fv, isDirty))}
    >
      <Field
        {...register("o_legal_entity_type")}
        label="Legal entity type"
        sub="You can usually find it in your registration document."
        required
        placeholder="e.g. Nonprofit Organization"
        error={errors.o_legal_entity_type?.message}
      />
      <Field
        {...register("o_project_description")}
        type="textarea"
        label="Mission and charitable activities"
        rows={5}
        required
        error={errors.o_project_description?.message}
      />
      <SignActions pending={pending} refusal={refusal} label="Sign agreement" />
    </Frm>
  );
}
