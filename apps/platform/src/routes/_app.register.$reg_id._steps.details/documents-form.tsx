import { Actions, LoadText, Select } from "@better-giving/ui";
import { valibotResolver } from "@hookform/resolvers/valibot";
import {
  type Control,
  type SubmitHandler,
  useController,
  useForm,
  useWatch,
} from "react-hook-form";
import { NavLink, useNavigate } from "react-router";
import { DocUpload } from "#/components/upload/doc-upload";
import { states } from "#/constants/us-states";
import type { IReg, TRegUpdate } from "@/reg";
import { steps } from "@/reg/routes";
import { documents_fv, file_spec, type IDocumentsFv } from "./schema";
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
    if (!isDirty && done) return navigate(`../${steps.banking}`);
    const update: TRegUpdate = { update_type: "fs-details", ...fv };
    step.submit(update);
  };

  return (
    <form
      className="w-full"
      onSubmit={handleSubmit(submit, step.clear_refusal)}
    >
      <h2 className="text-xl mb-6">Corporation documents</h2>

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
        hint="The filed copy, with the state's stamp."
        disabled={busy}
      />
      <DocField
        control={control}
        name="o_good_standing_cert"
        label="Certificate of good standing"
        hint="A current one from the state office that registers corporations."
        disabled={busy}
      />
      <DocField
        control={control}
        name="o_ein_letter"
        label="IRS EIN confirmation letter"
        hint="CP 575 or 147C."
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
  hint: string;
  disabled: boolean;
}

function DocField({ control, name, label, hint, disabled }: IDocField) {
  const { field, fieldState } = useController({ control, name });
  return (
    <DocUpload
      ref={field.ref}
      label={label}
      hint={hint}
      required
      value={field.value}
      on_change={field.onChange}
      spec={file_spec}
      // disabled, an uploading field would look unavailable while its Cancel
      // still works
      disabled={disabled && field.value !== "loading"}
      error={fieldState.error?.message}
      classes="mt-8"
    />
  );
}
