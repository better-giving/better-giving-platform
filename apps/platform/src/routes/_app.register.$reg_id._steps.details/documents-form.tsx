import {
  Actions,
  FileDropzone,
  Label,
  LoadText,
  Select,
} from "@better-giving/ui";
import { valibotResolver } from "@hookform/resolvers/valibot";
import type { ReactNode } from "react";
import {
  type Control,
  type SubmitHandler,
  useController,
  useForm,
  useWatch,
} from "react-hook-form";
import { NavLink, useNavigate } from "react-router";
import { states } from "#/constants/us-states";
import { report_error } from "#/errors/report";
import { upload_document } from "#/helpers/upload-file";
import { steps } from "#/pages/registration/routes";
import { doc_href } from "@/docs";
import type { IReg, TRegUpdate } from "@/reg";
import {
  document_hint,
  documents_fv,
  file_spec,
  type IDocumentsFv,
} from "./schema";
import { type IStepSubmit, StepNotice } from "./step-notice";

interface IDocumentsForm extends IStepSubmit {
  reg: IReg;
  /** the step is already answered: an unchanged form moves on without saving */
  done: boolean;
}

/** path a: the corporation's state of incorporation and its documents */
export function DocumentsForm({ reg, done, ...step }: IDocumentsForm) {
  const navigate = useNavigate();
  const {
    control,
    handleSubmit,
    formState: { errors, isDirty },
  } = useForm<IDocumentsFv>({
    resolver: valibotResolver(documents_fv),
    defaultValues: {
      o_incorporation_state: reg.o_incorporation_state ?? "",
      o_articles_of_incorporation: reg.o_articles_of_incorporation ?? "",
      o_good_standing_cert: reg.o_good_standing_cert ?? "",
      o_ein_letter: reg.o_ein_letter ?? "",
    },
  });
  const { field: state } = useController({
    control,
    name: "o_incorporation_state",
  });

  const uploads = useWatch({
    control,
    name: [
      "o_articles_of_incorporation",
      "o_good_standing_cert",
      "o_ein_letter",
    ],
  });
  const busy = step.busy || uploads.includes("loading");

  const submit: SubmitHandler<IDocumentsFv> = (fv) => {
    if (busy) return;
    if (!isDirty && done) return navigate(`../${steps.fsa}`);
    const update: TRegUpdate = { update_type: "fs-details", ...fv };
    step.submit(update);
  };

  return (
    <form
      className="w-full"
      onSubmit={handleSubmit(submit, step.clear_refusal)}
    >
      <h2 className="text-center sm:text-left text-xl mb-2">
        Corporation documents
      </h2>
      <p className="text-sm text-gray-11 mb-6">
        Upload clear copies of each document.
      </p>

      <Select<string>
        ref={state.ref}
        value={state.value || undefined}
        onChange={state.onChange}
        disabled={busy}
        required
        label="State of incorporation"
        placeholder="Select a state"
        classes={{
          button: "[&>svg]:size-3.5",
          options: "text-sm",
          container: "sm:max-w-80",
        }}
        options={states}
        option_disp={(s) => s}
        error={errors.o_incorporation_state?.message}
      />

      <DocField
        control={control}
        name="o_articles_of_incorporation"
        label="Articles of incorporation"
        sub="The filed copy, with the state's stamp."
        disabled={busy}
      />
      <DocField
        control={control}
        name="o_good_standing_cert"
        label="Certificate of good standing"
        sub="A current one from your state's Secretary of State."
        disabled={busy}
      />
      <DocField
        control={control}
        name="o_ein_letter"
        label="IRS EIN confirmation letter"
        sub="CP 575 or 147C."
        disabled={busy}
      />

      <StepNotice {...step} />
      <Actions classes="mt-8">
        <NavLink
          aria-disabled={busy}
          onClick={busy ? (event) => event.preventDefault() : undefined}
          to={`../${steps.org_details}`}
          className="min-w-32 btn btn-secondary"
        >
          Back
        </NavLink>
        <button
          disabled={busy}
          type="submit"
          className="min-w-32 btn btn-primary"
        >
          <LoadText is_loading={step.busy}>Continue</LoadText>
        </button>
      </Actions>
    </form>
  );
}

interface IDocField {
  control: Control<IDocumentsFv>;
  name: Exclude<keyof IDocumentsFv, "o_incorporation_state">;
  label: string;
  sub: ReactNode;
  disabled: boolean;
}

function DocField({ control, name, label, sub, disabled }: IDocField) {
  const { field, fieldState } = useController({ control, name });
  return (
    <FileDropzone
      ref={field.ref}
      // the uploading dropzone itself stays enabled: it reports the upload as busy in place
      disabled={disabled && field.value !== "loading"}
      dropzone_name={label}
      classes="mt-8"
      label={
        <>
          <Label required className="mb-1">
            {label}
          </Label>
          <p className="text-sm text-gray-11 mb-1">{sub}</p>
        </>
      }
      value={field.value}
      onChange={field.onChange}
      specs={file_spec}
      document_hint={document_hint}
      error={fieldState.error?.message}
      upload={upload_document}
      view_href={doc_href}
      report_error={report_error}
    />
  );
}
