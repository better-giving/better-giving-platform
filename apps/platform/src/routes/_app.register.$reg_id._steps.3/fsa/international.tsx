import {
  Actions,
  ExtLink,
  Field,
  FileDropzone,
  Form as Frm,
  Label,
  LoadText,
} from "@better-giving/ui";
import { fileOutput } from "@better-giving/ui/helpers";
import { valibotResolver } from "@hookform/resolvers/valibot";
import { SquareArrowOutUpRight } from "lucide-react";
import { useState } from "react";
import { type SubmitHandler, useController, useForm } from "react-hook-form";
import { Link, useFetcher, useNavigate } from "react-router";
import * as v from "valibot";
import { upload_document } from "#/helpers/upload-file";
import { doc_href } from "@/docs";
import { report_error } from "@/errors/report";
import type { IFsaDocs } from "@/reg";
import { steps } from "@/reg/routes";
import { fsa_docs_fv } from "@/reg/schema";
import { $req } from "@/schemas";
import { fileSpec, type Props } from "./types";

const schema = v.object({
  o_registration_number: v.pipe($req, v.toLowerCase()),
  o_legal_entity_type: fsa_docs_fv.entries.o_legal_entity_type,
  o_project_description: v.unwrap(fsa_docs_fv.entries.o_project_description),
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
      o_legal_entity_type: reg.o_legal_entity_type ?? "",
      o_project_description: reg.o_project_description ?? "",
    },
  });
  const { field: poi } = useController({ control, name: "proof_of_identity" });
  const { field: por } = useController({ control, name: "proof_of_reg" });
  return { register, handleSubmit, errors, isDirty, poi, por };
};

/** the agreement step of an application from outside the u.s. */
export function InternationalFsaForm({ reg }: Props) {
  const { poi, por, isDirty, handleSubmit, errors, register } = use_rhf(reg);
  const is_uploading = poi.value === "loading" || por.value === "loading";

  const fetcher = useFetcher();
  const [is_redirecting, set_is_redirecting] = useState(false);
  const is_submitting = fetcher.state !== "idle";

  //use separate state to show redirection
  const navigate = useNavigate();

  const submit: SubmitHandler<FV> = async (fv) => {
    //signed agreement and user didn't change any documents
    if (!isDirty && reg.o_fsa_signed_doc_url) {
      return navigate(`../${steps.banking}`);
    }

    //existing url and user doesn't change any documents
    if (!isDirty && reg.o_fsa_signing_url) {
      set_is_redirecting(true);
      window.location.href = reg.o_fsa_signing_url;
      return;
    }

    const docs: IFsaDocs = {
      o_registration_number: fv.o_registration_number,
      r_proof_of_identity: fv.proof_of_identity,
      o_proof_of_reg: fv.proof_of_reg,
      o_legal_entity_type: fv.o_legal_entity_type,
      o_project_description: fv.o_project_description,
    };

    fetcher.submit(docs, {
      encType: "application/json",
      method: "POST",
      action: "fsa",
    });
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
        specs={fileSpec}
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
        specs={fileSpec}
        error={errors.proof_of_reg?.message}
        upload={upload_document}
        view_href={doc_href}
        report_error={report_error}
      />

      <Field
        {...register("o_legal_entity_type")}
        label="What type of legal entity is your organization registered as? This can
        usually be found in your registration/organizing document"
        required
        classes={{ container: "mb-2 mt-10" }}
        placeholder="e.g. Nonprofit Organization"
        error={errors.o_legal_entity_type?.message}
      />

      <Field
        {...register("o_project_description")}
        type="textarea"
        label="Please provide a description of your organization's charitable activities as well as your charitable mission."
        required
        classes={{ container: "mb-6 mt-10" }}
        placeholder=""
        error={errors.o_project_description?.message}
      />

      {reg.o_fsa_signed_doc_url ? (
        <ExtLink
          href={reg.o_fsa_signed_doc_url}
          className="text-sm link flex items-center gap-2"
        >
          <SquareArrowOutUpRight className="icon-xl" />
          <span>Signed fiscal sponsorship agreement</span>
        </ExtLink>
      ) : null}

      <Actions classes="mt-8">
        <Link
          aria-disabled={is_submitting || is_redirecting}
          to={`../${steps.org_details}`}
          className="min-w-32 btn-secondary btn"
        >
          Back
        </Link>
        <button
          disabled={is_submitting || is_redirecting || is_uploading}
          type="submit"
          className="min-w-32 btn btn-primary"
        >
          <LoadText
            is_loading={is_submitting || is_redirecting}
            text={is_submitting ? "Submitting.." : "Redirecting.."}
          >
            {reg.o_fsa_signed_doc_url ? "Continue" : "Sign"}
          </LoadText>
        </button>
      </Actions>
    </Frm>
  );
}
