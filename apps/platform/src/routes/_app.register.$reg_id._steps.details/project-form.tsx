import {
  Actions,
  ExtLink,
  Field,
  FileDropzone,
  Label,
  LoadText,
  Radio,
  RadioGroup,
  Select,
} from "@better-giving/ui";
import { valibotResolver } from "@hookform/resolvers/valibot";
import { Plus, SquareArrowOutUpRight } from "lucide-react";
import { useEffect, useId } from "react";
import {
  type Control,
  type SubmitHandler,
  type UseFormRegister,
  useController,
  useFieldArray,
  useForm,
  useWatch,
} from "react-hook-form";
import { NavLink, useFetcher, useNavigate } from "react-router";
import { report_error } from "#/errors/report";
import { upload_document } from "#/helpers/upload-file";
import { steps } from "#/pages/registration/routes";
import { doc_href } from "@/docs";
import type { IReg, TRegUpdate } from "@/reg";
import {
  dollars,
  file_spec,
  type IProjectFv,
  MAX_PEOPLE,
  project_fv,
} from "./schema";
import { type IStepSubmit, StepNotice } from "./step-notice";

interface IProjectForm extends IStepSubmit {
  reg: IReg;
  /** the step is already answered: an unchanged form moves on without saving */
  done: boolean;
}

const NO_PERSON = { name: "", role: "", email: "", id_doc: "" };

/** the w-9 is signed on anvil, which is a full page away: what was typed
 * before leaving is kept here for the tab, and put back on return */
const draft_key = (reg_id: string) => `reg-project-draft:${reg_id}`;

const defaults_of = (reg: IReg): IProjectFv => {
  const holder = reg.o_payout_holder_name;
  return {
    people: reg.o_responsible_individuals?.length
      ? reg.o_responsible_individuals
      : [NO_PERSON],
    w9_signed: !!reg.o_w9_doc_eid,
    budget_mode: (reg.o_budget_doc
      ? "upload"
      : reg.o_budget_amount != null
        ? "summary"
        : "") as IProjectFv["budget_mode"],
    budget_doc: reg.o_budget_doc ?? "",
    budget_amount:
      reg.o_budget_amount != null ? reg.o_budget_amount.toLocaleString() : "",
    budget_costs: reg.o_budget_costs ?? "",
    payout: (holder
      ? holder === reg.o_name
        ? "project"
        : "person"
      : "") as IProjectFv["payout"],
    payout_person: holder && holder !== reg.o_name ? holder : "",
  };
};

/** path b: who runs the project, its w-9, its budget, and whose name the
 * payout account is in */
export function ProjectForm({ reg, done, ...step }: IProjectForm) {
  const navigate = useNavigate();
  const w9 = useFetcher<{ status: number; message: string }>();
  const {
    control,
    register,
    handleSubmit,
    getValues,
    setValue,
    formState: { errors, isDirty },
  } = useForm<IProjectFv>({
    resolver: valibotResolver(project_fv),
    defaultValues: defaults_of(reg),
  });
  const people = useFieldArray({ control, name: "people" });
  const { replace: replace_people } = people;
  const { field: budget_doc } = useController({ control, name: "budget_doc" });
  const { field: payout_person } = useController({
    control,
    name: "payout_person",
  });
  const [budget_mode, payout, typed_people] = useWatch({
    control,
    name: ["budget_mode", "payout", "people"],
  });
  const names = (typed_people ?? [])
    .map((p) => p.name.trim())
    .filter((n, i, all) => n && all.indexOf(n) === i);

  // a draft saved on the way to the w-9 is read once, on arrival, and comes
  // back as changes, so the form saves it on Continue
  useEffect(() => {
    const key = draft_key(reg.id);
    const saved = sessionStorage.getItem(key);
    if (!saved) return;
    sessionStorage.removeItem(key);
    const {
      w9_signed: _,
      people: ps,
      ...rest
    } = JSON.parse(saved) as IProjectFv;
    replace_people(ps);
    for (const [k, val] of Object.entries(rest)) {
      setValue(k as keyof typeof rest, val, { shouldDirty: true });
    }
  }, [reg.id, replace_people, setValue]);

  const w9_failed =
    w9.state === "idle" && w9.data && "message" in w9.data
      ? w9.data.message
      : undefined;
  useEffect(() => {
    if (w9_failed) sessionStorage.removeItem(draft_key(reg.id));
  }, [w9_failed, reg.id]);

  const start_w9 = () => {
    sessionStorage.setItem(draft_key(reg.id), JSON.stringify(getValues()));
    w9.submit({}, { method: "POST", action: `/register/${reg.id}/w9-start` });
  };

  const submit: SubmitHandler<IProjectFv> = (fv) => {
    if (!isDirty && done) return navigate(`../${steps.fsa}`);
    const upload = fv.budget_mode === "upload";
    const update: TRegUpdate = {
      update_type: "fs-details",
      o_responsible_individuals: fv.people.map((p) => ({
        name: p.name,
        role: p.role,
        email: p.email,
        id_doc: p.id_doc,
      })),
      o_budget_doc: upload ? fv.budget_doc : null,
      o_budget_amount: upload ? null : dollars(fv.budget_amount),
      o_budget_costs: upload ? null : fv.budget_costs || null,
      o_payout_holder_name:
        fv.payout === "project" ? (reg.o_name ?? "") : fv.payout_person,
    };
    step.submit(update);
  };

  const busy = step.busy || w9.state !== "idle";

  return (
    <form
      className="w-full"
      onSubmit={handleSubmit(submit, step.clear_refusal)}
    >
      <h2 className="text-center sm:text-left text-xl mb-2">Project details</h2>
      <p className="text-sm text-gray-11">
        Who runs the project, its budget, and who gets paid.
      </p>

      <h3 className="text-lg mt-8">Responsible individuals</h3>
      <p className="text-sm text-gray-11 mb-4">
        Add each person accountable for the project and its money.
      </p>
      <div className="grid gap-3">
        {people.fields.map((f, i) => (
          <PersonCard
            key={f.id}
            index={i}
            control={control}
            register={register}
            errors={errors.people?.[i]}
            on_remove={
              people.fields.length > 1 ? () => people.remove(i) : undefined
            }
          />
        ))}
      </div>
      {errors.people?.root?.message || errors.people?.message ? (
        <p className="field-err mt-1">
          {errors.people?.root?.message ?? errors.people?.message}
        </p>
      ) : null}
      {people.fields.length < MAX_PEOPLE && (
        <button
          type="button"
          className="btn btn-secondary mt-3 gap-2"
          onClick={() => people.append(NO_PERSON)}
        >
          <Plus className="size-3.5" aria-hidden />
          Add another person
        </button>
      )}

      <h3 className="text-lg mt-10 mb-3">Tax form</h3>
      <Label required className="mb-1">
        W-9
      </Label>
      <p className="text-sm text-gray-11 mb-3">
        You'll fill it in and sign it on Anvil, our e-signature provider, then
        come back here.
      </p>
      {reg.o_w9_doc_eid ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          <span className="font-medium">W-9 signed</span>
          <ExtLink
            href={`/api/anvil-doc/${reg.o_w9_doc_eid}`}
            className="link inline-flex items-center gap-1"
          >
            Download
            <SquareArrowOutUpRight className="size-3.5" aria-hidden />
          </ExtLink>
          <button
            type="button"
            className="link"
            disabled={busy}
            onClick={start_w9}
          >
            <LoadText is_loading={w9.state !== "idle"} text="Opening..">
              Sign again
            </LoadText>
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busy}
          onClick={start_w9}
        >
          <LoadText is_loading={w9.state !== "idle"} text="Opening..">
            Fill and sign W-9
          </LoadText>
        </button>
      )}
      {errors.w9_signed?.message && !reg.o_w9_doc_eid && (
        <p className="field-err mt-1">{errors.w9_signed.message}</p>
      )}
      {w9_failed && (
        <p role="alert" className="field-err mt-1">
          {w9_failed}
        </p>
      )}

      <h3 className="text-lg mt-10 mb-3">Project budget</h3>
      <RadioGroup
        legend={
          <span className="label" data-required="true">
            How do you want to share it?
          </span>
        }
        name="budget_mode"
        error={errors.budget_mode?.message}
      >
        <div className="flex flex-wrap gap-x-6">
          <Radio {...register("budget_mode")} value="upload">
            Upload a budget
          </Radio>
          <Radio {...register("budget_mode")} value="summary">
            Enter a summary
          </Radio>
        </div>
      </RadioGroup>
      {budget_mode === "upload" && (
        <FileDropzone
          ref={budget_doc.ref}
          dropzone_name="Budget"
          classes="mt-6"
          label={
            <Label required className="mb-1">
              Budget
            </Label>
          }
          value={budget_doc.value}
          onChange={budget_doc.onChange}
          specs={file_spec}
          error={errors.budget_doc?.message}
          upload={upload_document}
          view_href={doc_href}
          report_error={report_error}
        />
      )}
      {budget_mode === "summary" && (
        <>
          <Field
            {...register("budget_amount")}
            label="Expected budget for the next 12 months"
            required
            inputMode="numeric"
            prefix="$"
            suffix="USD"
            classes={{ container: "mt-6 sm:max-w-80" }}
            error={errors.budget_amount?.message}
          />
          <Field
            {...register("budget_costs")}
            type="textarea"
            label="Main costs"
            classes={{ container: "mt-6" }}
            error={errors.budget_costs?.message}
          />
        </>
      )}

      <h3 className="text-lg mt-10 mb-3">Payouts</h3>
      <RadioGroup
        legend={
          <span className="label" data-required="true">
            Whose name is the bank account in?
          </span>
        }
        name="payout"
        error={errors.payout?.message}
      >
        <Radio {...register("payout")} value="project">
          The project: {reg.o_name}
        </Radio>
        <Radio {...register("payout")} value="person">
          A responsible individual
        </Radio>
      </RadioGroup>
      {payout === "person" && (
        <Select<string>
          ref={payout_person.ref}
          value={payout_person.value || undefined}
          onChange={payout_person.onChange}
          required
          label={
            <>
              Account holder
              <span className="block text-sm font-normal text-gray-11 mt-1">
                The bank account you add in Banking must be in this name.
              </span>
            </>
          }
          placeholder="Select a person"
          classes={{ options: "text-sm", container: "mt-6 sm:max-w-80" }}
          options={names}
          option_disp={(n) => n}
          error={errors.payout_person?.message}
        />
      )}

      <StepNotice message={step.message} />
      <Actions classes="mt-8">
        <NavLink
          aria-disabled={busy}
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

interface IPersonCard {
  index: number;
  control: Control<IProjectFv>;
  register: UseFormRegister<IProjectFv>;
  errors?: {
    name?: { message?: string };
    role?: { message?: string };
    email?: { message?: string };
  };
  /** absent for the only person: there is always at least one */
  on_remove?: () => void;
}

function PersonCard({
  index,
  control,
  register,
  errors,
  on_remove,
}: IPersonCard) {
  const n = index + 1;
  const { field: id_doc, fieldState } = useController({
    control,
    name: `people.${index}.id_doc`,
  });
  const heading_id = useId();
  return (
    <div
      role="group"
      aria-labelledby={heading_id}
      className="rounded border border-gray-6 p-4"
    >
      <div className="flex items-center justify-between mb-3">
        <h4 id={heading_id} className="text-sm font-semibold">
          Person {n}
        </h4>
        {on_remove && (
          <button
            type="button"
            onClick={on_remove}
            className="text-sm font-semibold text-destructive-subtle-fg hover:underline"
          >
            Remove person
            <span className="sr-only"> {n}</span>
          </button>
        )}
      </div>
      <div className="grid gap-x-4 sm:grid-cols-2">
        <Field
          {...register(`people.${index}.name`)}
          label="Full name"
          required
          autoComplete="off"
          error={errors?.name?.message}
        />
        <Field
          {...register(`people.${index}.role`)}
          label="Title or role"
          required
          classes={{ container: "mt-4 sm:mt-0" }}
          error={errors?.role?.message}
        />
      </div>
      <Field
        {...register(`people.${index}.email`)}
        type="email"
        label="Email"
        required
        classes={{ container: "mt-4" }}
        error={errors?.email?.message}
      />
      <FileDropzone
        ref={id_doc.ref}
        dropzone_name={`Government ID, person ${n}`}
        classes="mt-4"
        label={
          <>
            <Label required className="mb-1">
              Government ID
            </Label>
            <p className="text-sm text-gray-11 mb-1">
              Passport, driver's license, or ID card.
            </p>
          </>
        }
        value={id_doc.value}
        onChange={id_doc.onChange}
        specs={file_spec}
        error={fieldState.error?.message}
        upload={upload_document}
        view_href={doc_href}
        report_error={report_error}
      />
    </div>
  );
}
