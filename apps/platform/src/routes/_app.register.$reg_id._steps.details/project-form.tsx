import {
  Actions,
  ExtLink,
  Field,
  FileDropzone,
  Label,
  LoadText,
  MaskedInput,
  Radio,
  RadioGroup,
  Select,
} from "@better-giving/ui";
import { dollar } from "@better-giving/ui/masks";
import { valibotResolver } from "@hookform/resolvers/valibot";
import { Plus, SquareArrowOutUpRight } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef } from "react";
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
import { is_project_company, payout_holder_name } from "@/reg/schema";
import {
  document_hint,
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

/** the w-9 signs on anvil, a full page away: the draft keeps this tab's
 * entries and restores them on return */
const draft_key = (reg_id: string) => `reg-project-draft:${reg_id}`;

const defaults_of = (reg: IReg): IProjectFv => {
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
      reg.o_budget_amount != null ? String(reg.o_budget_amount) : "",
    budget_costs: reg.o_budget_costs ?? "",
    payout: (reg.o_payout_holder_type ?? "") as IProjectFv["payout"],
    payout_person:
      reg.o_payout_holder_type === "person"
        ? (reg.o_payout_holder_name?.trim() ?? "")
        : "",
  };
};

const validate_project = valibotResolver(project_fv);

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
    // keep both budget drafts in the form, but validate only the chosen one.
    resolver: (values, context, options) =>
      validate_project(
        values.budget_mode === "upload"
          ? { ...values, budget_amount: "", budget_costs: "" }
          : { ...values, budget_doc: "" },
        context,
        options
      ),
    defaultValues: defaults_of(reg),
  });
  const people = useFieldArray({ control, name: "people" });
  const { replace: replace_people } = people;
  const people_ref = useRef<HTMLDivElement>(null);
  const focus_person = useRef<number | null>(null);
  const { field: w9_signed } = useController({ control, name: "w9_signed" });
  const w9_error_id = useId();
  const w9_failed_id = useId();

  // a removal unmounts the focused button and an append opens a new card:
  // the heading of the card that lands in that place takes focus
  useLayoutEffect(() => {
    if (focus_person.current == null) return;
    const index = focus_person.current;
    focus_person.current = null;
    people_ref.current
      ?.querySelector<HTMLElement>(`[data-person-heading="${index}"]`)
      ?.focus();
  }, [people.fields]);

  const remove_person = (index: number) => {
    focus_person.current = Math.min(index, people.fields.length - 2);
    people.remove(index);
  };
  const append_person = () => {
    focus_person.current = people.fields.length;
    people.append(NO_PERSON, { shouldFocus: false });
  };
  const { field: budget_doc } = useController({ control, name: "budget_doc" });
  const { field: budget_amount } = useController({
    control,
    name: "budget_amount",
  });
  const { field: payout_person } = useController({
    control,
    name: "payout_person",
  });
  const [budget_mode, payout, typed_people] = useWatch({
    control,
    name: ["budget_mode", "payout", "people"],
  });
  const company = is_project_company(reg.o_type, reg.o_legal_entity_type);
  const personal_account = company && payout === "person";
  const project_name = company ? payout_holder_name(reg) : reg.o_name;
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

  const uploading_id = typed_people.some((p) => p.id_doc === "loading");
  const uploading_budget = budget_doc.value === "loading";
  const leaving = step.busy || w9.state !== "idle";
  const busy = leaving || uploading_id || uploading_budget;

  const submit: SubmitHandler<IProjectFv> = (fv) => {
    if (busy || personal_account) return;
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
      o_payout_holder_type: fv.payout,
      o_payout_holder_name:
        fv.payout === "project" ? (reg.o_name ?? "") : fv.payout_person,
    };
    step.submit(update);
  };

  return (
    <form
      className="w-full"
      onSubmit={handleSubmit(submit, step.clear_refusal)}
    >
      <h2 className="text-xl mb-2">Project details</h2>
      <p className="text-sm text-gray-11">
        Who runs the project, its budget, and who gets paid.
      </p>

      <h3 className="text-lg mt-10 mb-1">Responsible individuals</h3>
      <p className="text-sm text-gray-11 mb-4">
        Add each person accountable for the project and its money.
      </p>
      <div ref={people_ref} className="grid gap-3">
        {people.fields.map((f, i) => (
          <PersonCard
            key={f.id}
            index={i}
            control={control}
            register={register}
            errors={errors.people?.[i]}
            lock_removal={uploading_id || leaving}
            leaving={leaving}
            on_remove={
              people.fields.length > 1 ? () => remove_person(i) : undefined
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
          className="btn btn-secondary mt-3 gap-2 max-sm:w-full"
          onClick={append_person}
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
            className="link disabled:text-gray-11"
            disabled={busy}
            aria-describedby={w9_failed ? w9_failed_id : undefined}
            onClick={start_w9}
          >
            <LoadText is_loading={w9.state !== "idle"} text="Opening..">
              Sign again
            </LoadText>
          </button>
        </div>
      ) : (
        <button
          ref={w9_signed.ref}
          type="button"
          className="btn btn-secondary"
          disabled={busy}
          aria-describedby={
            [
              errors.w9_signed?.message ? w9_error_id : undefined,
              w9_failed ? w9_failed_id : undefined,
            ]
              .filter(Boolean)
              .join(" ") || undefined
          }
          onClick={start_w9}
        >
          <LoadText is_loading={w9.state !== "idle"} text="Opening..">
            Fill and sign W-9
          </LoadText>
        </button>
      )}
      {errors.w9_signed?.message && !reg.o_w9_doc_eid && (
        <p id={w9_error_id} role="alert" className="field-err mt-1">
          {errors.w9_signed.message}
        </p>
      )}
      {w9_failed && (
        <p id={w9_failed_id} role="alert" className="field-err mt-1">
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
        disabled={uploading_budget || leaving}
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
          disabled={leaving}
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
          document_hint={document_hint}
          error={errors.budget_doc?.message}
          upload={upload_document}
          view_href={doc_href}
          report_error={report_error}
        />
      )}
      {budget_mode === "summary" && (
        <>
          <MaskedInput
            id="budget_amount"
            ref={budget_amount.ref}
            mask={dollar}
            value={dollar.format(budget_amount.value)}
            onChange={(v) => budget_amount.onChange(dollar.unmask(v))}
            onBlur={budget_amount.onBlur}
            label="Expected budget for the next 12 months"
            required
            inputMode="numeric"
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
        error={
          personal_account
            ? "Companies must use a business account. Choose the project account."
            : errors.payout?.message
        }
      >
        <div className="grid gap-1">
          <Radio
            {...register("payout")}
            value="project"
            classes="items-start py-0.5 [&>input]:mt-0.5"
          >
            The project{project_name && `: ${project_name}`}
          </Radio>
          <Radio
            {...register("payout")}
            value="person"
            disabled={company}
            classes="items-start py-0.5 [&>input]:mt-0.5"
          >
            A responsible individual (not for an LLC or corporation)
          </Radio>
        </div>
      </RadioGroup>
      {!company && payout === "person" && (
        <Select<string>
          ref={payout_person.ref}
          value={payout_person.value || undefined}
          onChange={payout_person.onChange}
          required
          label={
            <>
              Account holder
              {/* ordered last, so the required star stays beside the name */}
              <span className="order-1 basis-full text-sm font-normal text-gray-11 mt-1">
                The bank account you add in Banking must be in this name.
              </span>
            </>
          }
          placeholder="Select a person"
          classes={{
            button: "[&>svg]:size-3.5",
            options: "text-sm",
            label: "flex flex-wrap gap-x-1",
            container: "mt-6 sm:max-w-80",
          }}
          options={names}
          option_disp={(n) => n}
          error={errors.payout_person?.message}
        />
      )}

      <StepNotice message={step.message} />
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
          disabled={busy || personal_account}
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
  lock_removal: boolean;
  leaving: boolean;
}

function PersonCard({
  index,
  control,
  register,
  errors,
  on_remove,
  lock_removal,
  leaving,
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
      className="bg-panel rounded p-4"
    >
      <div className="flex items-center justify-between mb-3">
        <h4
          id={heading_id}
          data-person-heading={index}
          tabIndex={-1}
          className="text-sm font-semibold focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2"
        >
          Person {n}
        </h4>
        {on_remove && (
          <button
            type="button"
            disabled={lock_removal}
            onClick={on_remove}
            className="text-sm font-semibold text-destructive-subtle-fg enabled:hover:underline disabled:text-gray-11 focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2"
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
        disabled={leaving}
        dropzone_name={`Government ID, person ${n}`}
        classes="mt-4"
        label={
          <>
            <Label required className="mb-1">
              Government ID
            </Label>
            <p className="text-sm text-gray-11 mb-2">
              Passport, driver's license, or ID card.
            </p>
          </>
        }
        value={id_doc.value}
        onChange={id_doc.onChange}
        specs={file_spec}
        document_hint={document_hint}
        error={fieldState.error?.message}
        upload={upload_document}
        view_href={doc_href}
        report_error={report_error}
      />
    </div>
  );
}
