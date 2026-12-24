import {
  Actions,
  Field,
  FileDropzone,
  Form as Frm,
  Label,
  LoadText,
} from "@better-giving/ui";
import { fileOutput } from "@better-giving/ui/helpers";
import { valibotResolver } from "@hookform/resolvers/valibot";
import { type SubmitHandler, useController, useForm } from "react-hook-form";
import { Link, useFetcher, useNavigate } from "react-router";
import * as v from "valibot";
import { upload_document } from "#/helpers/upload-file";
import { FormNotice } from "#/pages/@sections/form-notice";
import { doc_href } from "@/docs";
import { report_error } from "@/errors/report";
import type { IReg, TRegUpdate } from "@/reg";
import { steps } from "@/reg/routes";
import { $req } from "@/schemas";
import { file_spec } from "../_app.register.$reg_id._steps.details/schema";

interface Props {
  reg: IReg;
}

const schema = v.object({
  o_registration_number: v.pipe($req, v.toLowerCase()),
  proof_of_identity: fileOutput({ required: true }),
  proof_of_reg: fileOutput({ required: true }),
});

interface FV extends v.InferOutput<typeof schema> {}

const use_rhf = (reg: Props["reg"]) => {
  const {
    control,
    handleSubmit,
    formState: { errors, isDirty },
    register,
  } = useForm<FV>({
    resolver: valibotResolver(schema),
    defaultValues: {
      proof_of_identity: reg.r_proof_of_identity ?? "",
      proof_of_reg: reg.o_proof_of_reg ?? "",
      o_registration_number: reg.o_registration_number ?? "",
    },
  });
  const { field: poi } = useController({ control, name: "proof_of_identity" });
  const { field: por } = useController({ control, name: "proof_of_reg" });
  return { register, handleSubmit, errors, isDirty, poi, por };
};

/** the documents staff review for an application from outside the u.s. */
export function DocumentsForm({ reg }: Props) {
  const { poi, por, isDirty, handleSubmit, errors, register } = use_rhf(reg);
  const is_uploading = poi.value === "loading" || por.value === "loading";

  const fetcher = useFetcher<{ message?: string }>();
  const is_submitting = fetcher.state !== "idle";
  const refusal = is_submitting ? undefined : fetcher.data?.message;
  const navigate = useNavigate();

  const submit: SubmitHandler<FV> = (fv) => {
    if (!isDirty) return navigate(`../${steps.banking}`);
    const update: TRegUpdate = {
      update_type: "fsa-doc",
      o_registration_number: fv.o_registration_number,
      r_proof_of_identity: fv.proof_of_identity,
      o_proof_of_reg: fv.proof_of_reg,
    };
    fetcher.submit(
      { ...update },
      { encType: "application/json", method: "POST", action: "." }
    );
  };

  return (
    <Frm className="w-full" onSubmit={handleSubmit(submit)}>
      <h4 className="text-center sm:text-left">Government issued ID</h4>

      <FileDropzone
        ref={poi.ref}
        dropzone_name="Government issued ID"
        classes="mt-1"
        label={
          <Label required className="mb-2">
            Please provide passport, driver's license, or ID card.
          </Label>
        }
        value={poi.value}
        onChange={poi.onChange}
        specs={file_spec}
        error={errors.proof_of_identity?.message}
        upload={upload_document}
        view_href={doc_href}
        report_error={report_error}
      />

      <Field
        {...register("o_registration_number")}
        label="Registration number (numbers and letters only)"
        required
        classes={{ container: "mb-6 mt-10" }}
        placeholder="e.g. xxxxxxxxxxxx"
        error={errors.o_registration_number?.message}
      />

      <FileDropzone
        ref={por.ref}
        dropzone_name="Proof of registration"
        classes="mt-10"
        label={
          <Label className="mb-2" required>
            Proof of registration as a 501(c)(3) nonprofit or equivalent
          </Label>
        }
        value={por.value}
        onChange={por.onChange}
        specs={file_spec}
        error={errors.proof_of_reg?.message}
        upload={upload_document}
        view_href={doc_href}
        report_error={report_error}
      />

      {refusal && <FormNotice classes="mt-6">{refusal}</FormNotice>}
      <Actions classes="mt-8">
        <Link
          aria-disabled={is_submitting}
          to={`../${steps.org_details}`}
          className="min-w-32 btn-secondary btn"
        >
          Back
        </Link>
        <button
          disabled={is_submitting || is_uploading}
          type="submit"
          className="min-w-32 btn btn-primary"
        >
          <LoadText is_loading={is_submitting} text="Submitting..">
            Continue
          </LoadText>
        </button>
      </Actions>
    </Frm>
  );
}
