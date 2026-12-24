import {
  Actions,
  ExtLink,
  Field,
  FileDropzone,
  Label,
  LoadText,
  MaskedInput,
  Modal,
  Radio,
  RadioGroup,
  Select,
} from "@better-giving/ui";
import { dollar } from "@better-giving/ui/masks";
import { valibotResolver } from "@hookform/resolvers/valibot";
import { Plus, SquareArrowOutUpRight } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import {
  type SubmitHandler,
  useController,
  useForm,
  useWatch,
} from "react-hook-form";
import { NavLink, useFetcher, useNavigate } from "react-router";
import { upload_document } from "#/helpers/upload-file";
import { doc_href } from "@/docs";
import { report_error } from "@/errors/report";
import type { IReg, TRegUpdate } from "@/reg";
import { steps } from "@/reg/routes";
import { may_pay_person } from "@/reg/schema";
import {
  document_hint,
  dollars,
  file_spec,
  type IPersonFv,
  type IProjectFv,
  MAX_PEOPLE,
  person_fv,
  project_fv,
} from "./schema";
import { type IStepSubmit, StepNotice } from "./step-notice";

interface IProjectForm extends IStepSubmit {
  reg: IReg;
  /** the step is already answered: an unchanged form moves on without saving */
  done: boolean;
}

const NO_PERSON: IPersonFv = { name: "", role: "", email: "", id_doc: "" };

interface IPersonDialog {
  open: boolean;
  /** place in the list: one past the end while adding */
  index: number;
  /** absent while adding */
  person?: IPersonFv;
}

/** the w-9 signs on anvil, a full page away: the draft keeps this tab's
 * entries and restores them on return */
const draft_key = (reg_id: string) => `reg-project-draft:${reg_id}`;

const w9_status = (reg: IReg) =>
  reg.o_w9_doc_eid ? true : reg.fsa_released_at ? false : null;

const defaults_of = (reg: IReg): IProjectFv => {
  return {
    people: reg.o_responsible_individuals ?? [],
    w9_signed: w9_status(reg),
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

/** the answers a save sends: only the chosen budget and payout */
const update_of = (fv: IProjectFv): TRegUpdate => {
  const upload = fv.budget_mode === "upload";
  return {
    update_type: "fs-details",
    o_responsible_individuals: fv.people.map((p) => ({
      name: p.name,
      role: p.role,
      email: p.email,
      id_doc: p.id_doc,
    })),
    o_budget_doc: upload ? fv.budget_doc : null,
    o_budget_amount: upload ? null : dollars(fv.budget_amount),
    o_budget_costs: upload ? null : fv.budget_costs.trim() || null,
    o_payout_holder_type: fv.payout,
    o_payout_holder_name: fv.payout === "person" ? fv.payout_person : null,
  };
};

const answers_changed = (fv: IProjectFv, reg: IReg) =>
  JSON.stringify(update_of(fv)) !== JSON.stringify(update_of(defaults_of(reg)));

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
        {
          ...values,
          // saving a change withdraws the release, and can clear a signed w-9,
          // so the w-9 waits for the next release
          w9_signed: answers_changed(values, reg) ? null : w9_status(reg),
          ...(values.budget_mode === "upload"
            ? { budget_amount: "", budget_costs: "" }
            : { budget_doc: "" }),
        },
        context,
        options
      ),
    defaultValues: defaults_of(reg),
  });
  const { field: people } = useController({ control, name: "people" });
  const [dialog, set_dialog] = useState<IPersonDialog>({
    open: false,
    index: 0,
  });
  const people_ref = useRef<HTMLUListElement>(null);
  const add_ref = useRef<HTMLButtonElement>(null);
  const removed = useRef<number | null>(null);
  const people_error_id = useId();
  const { field: w9_signed } = useController({ control, name: "w9_signed" });
  const w9_error_id = useId();
  const w9_failed_id = useId();

  const edit_button = (index: number) =>
    people_ref.current?.children[index]?.querySelector("button") ?? null;

  // a removal unmounts the focused button: the next person's Edit takes focus,
  // the last one's when there is no next, or Add on an empty list
  useLayoutEffect(() => {
    if (removed.current == null) return;
    const index = Math.min(removed.current, people.value.length - 1);
    removed.current = null;
    (edit_button(index) ?? add_ref.current)?.focus();
  }, [people.value]);

  // a failed submit focuses the first invalid field in the order the names
  // were first registered, so the names after `people` and `w9_signed` are
  // registered here, in the order they render
  register("budget_mode");
  const { field: budget_doc } = useController({ control, name: "budget_doc" });
  const { field: budget_amount } = useController({
    control,
    name: "budget_amount",
  });
  register("budget_costs");
  register("payout");
  const { field: payout_person } = useController({
    control,
    name: "payout_person",
  });
  const save_person = (person: IPersonFv) => {
    const next = dialog.person
      ? people.value.map((p, i) => (i === dialog.index ? person : p))
      : [...people.value, person];
    people.onChange(next);
    // a renamed holder keeps the payout choice under the new name, unless
    // another person still holds the old one
    if (
      dialog.person &&
      payout_person.value === dialog.person.name &&
      !next.some((p) => p.name === dialog.person?.name)
    ) {
      payout_person.onChange(person.name);
    } else if (
      payout_person.value &&
      !next.some((p) => p.name === payout_person.value)
    ) {
      payout_person.onChange("");
    }
    set_dialog({ ...dialog, open: false });
  };
  const remove_person = (index: number) => {
    removed.current = index;
    const next = people.value.filter((_, i) => i !== index);
    people.onChange(next);
    if (
      payout_person.value &&
      !next.some((p) => p.name === payout_person.value)
    ) {
      payout_person.onChange("");
    }
  };
  const [budget_mode, payout] = useWatch({
    control,
    name: ["budget_mode", "payout"],
  });
  const legal_name_only = !may_pay_person(reg.o_legal_entity_type);
  const personal_account = legal_name_only && payout === "person";
  const legal_name = reg.o_legal_name?.trim();
  const names = [...new Set(people.value.map((p) => p.name))];

  // a draft saved on the way to the w-9 is read once, on arrival, and comes
  // back as changes, so the form saves it on Continue
  useEffect(() => {
    const key = draft_key(reg.id);
    const saved = sessionStorage.getItem(key);
    if (!saved) return;
    sessionStorage.removeItem(key);
    if (!reg.fsa_released_at && !reg.o_w9_doc_eid) return;
    const { w9_signed: _, ...rest } = JSON.parse(saved) as IProjectFv;
    for (const [k, val] of Object.entries(rest)) {
      setValue(k as keyof typeof rest, val, { shouldDirty: true });
    }
  }, [reg.id, reg.fsa_released_at, reg.o_w9_doc_eid, setValue]);

  const w9_failed =
    w9.state === "idle" && w9.data && "message" in w9.data
      ? w9.data.message
      : undefined;
  useEffect(() => {
    if (w9_failed) sessionStorage.removeItem(draft_key(reg.id));
  }, [w9_failed, reg.id]);

  // Back from the w-9 can restore this page as it was left, still opening and
  // with its answers in place, so the draft isn't needed
  const { reset: reset_w9 } = w9;
  useEffect(() => {
    const on_show = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      sessionStorage.removeItem(draft_key(reg.id));
      reset_w9();
    };
    window.addEventListener("pageshow", on_show);
    return () => window.removeEventListener("pageshow", on_show);
  }, [reset_w9, reg.id]);

  const start_w9 = () => {
    sessionStorage.setItem(draft_key(reg.id), JSON.stringify(getValues()));
    w9.submit({}, { method: "POST", action: `/register/${reg.id}/w9-start` });
  };

  const uploading_budget = budget_doc.value === "loading";
  const leaving = step.busy || w9.state !== "idle";
  const busy = leaving || uploading_budget;

  const submit: SubmitHandler<IProjectFv> = (fv) => {
    if (busy || personal_account) return;
    if (!isDirty && done) return navigate(`../${steps.fsa}`);
    step.submit(update_of(fv));
  };

  return (
    <>
      <form
        className="w-full"
        onSubmit={handleSubmit(submit, step.clear_refusal)}
      >
        <h2 className="text-xl mb-2">Project details</h2>
        <p className="text-sm text-gray-11">
          Who runs the project, its budget, and who gets paid.
          {reg.o_fsa_signed_doc_url
            ? " If you change anything here, we'll review the application again and you'll need to sign the agreement again."
            : reg.fsa_released_at &&
              " If you change anything here, we'll review the application again before you can sign."}
        </p>

        <h3 className="text-lg mt-10 mb-1">Responsible individuals</h3>
        <p className="text-sm text-gray-11 mb-4">
          Add each person accountable for the project and its money.
        </p>
        {people.value.length > 0 && (
          <ul
            ref={people_ref}
            className="mb-3 rounded border border-hairline divide-y divide-hairline text-sm"
          >
            {people.value.map((p, i) => (
              <li key={i} className="flex items-center gap-4 px-4 py-2.5">
                <span className="min-w-0 flex-1 font-medium wrap-anywhere">
                  {p.name}
                </span>
                <button
                  type="button"
                  className="link disabled:text-gray-11"
                  disabled={leaving}
                  onClick={() =>
                    set_dialog({ open: true, index: i, person: p })
                  }
                >
                  Edit<span className="sr-only"> {p.name}</span>
                </button>
                <button
                  type="button"
                  className="link disabled:text-gray-11"
                  disabled={leaving}
                  onClick={() => remove_person(i)}
                >
                  Remove<span className="sr-only"> {p.name}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {people.value.length < MAX_PEOPLE && (
          <button
            ref={(el) => {
              add_ref.current = el;
              people.ref(el);
            }}
            type="button"
            className="btn btn-secondary gap-2 max-sm:w-full"
            disabled={leaving}
            aria-describedby={
              errors.people?.message ? people_error_id : undefined
            }
            onClick={() =>
              set_dialog({ open: true, index: people.value.length })
            }
          >
            <Plus className="size-3.5" aria-hidden />
            Add a person
          </button>
        )}
        {errors.people?.message && (
          <p id={people_error_id} role="alert" className="field-err mt-1">
            {errors.people.message}
          </p>
        )}

        {(reg.fsa_released_at || reg.o_w9_doc_eid) && (
          <>
            <h3 className="text-lg mt-10 mb-3">Tax form</h3>
            <Label required className="mb-1">
              W-9
            </Label>
            {!reg.o_w9_doc_eid && (
              <p className="text-sm text-gray-11 mb-3">
                You'll fill it in and sign it on Anvil, our e-signature
                provider, then come back here.
              </p>
            )}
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
                {reg.fsa_released_at && (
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
                )}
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
          </>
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
              disabled={leaving}
              mask={dollar}
              value={dollar.format(budget_amount.value)}
              onChange={(v) => budget_amount.onChange(dollar.unmask(v))}
              onBlur={budget_amount.onBlur}
              label="Expected budget for the next 12 months"
              placeholder="e.g. $40,000"
              required
              inputMode="numeric"
              classes={{ container: "mt-6 sm:max-w-80" }}
              error={errors.budget_amount?.message}
            />
            <Field
              {...register("budget_costs")}
              disabled={leaving}
              type="textarea"
              label="Main costs"
              rows={3}
              placeholder="e.g. $25,000 for wells and pumps, $10,000 for staff, $5,000 for training."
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
          // on the group, not each radio: react-hook-form reads a radio with its
          // own `disabled` as unchecked, which would drop the choice
          disabled={leaving}
          name="payout"
          error={
            personal_account
              ? "Only an unincorporated group can use a responsible individual's account. Choose the legal name on your agreement."
              : errors.payout?.message
          }
        >
          <div className="grid gap-1">
            <Radio
              {...register("payout")}
              value="grantee"
              classes="items-start py-0.5 [&>input]:mt-0.5"
            >
              The legal name on your agreement{legal_name && `: ${legal_name}`}
            </Radio>
            <Radio
              {...register("payout")}
              value="person"
              disabled={legal_name_only}
              classes="items-start py-0.5 [&>input]:mt-0.5"
            >
              A responsible individual (unincorporated groups only)
            </Radio>
          </div>
        </RadioGroup>
        {!legal_name_only && payout === "person" && (
          <Select<string>
            ref={payout_person.ref}
            disabled={leaving}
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
      {/* beside the form, not in it: a submit in here would bubble to it */}
      <PersonDialog
        {...dialog}
        on_save={save_person}
        on_close={() => set_dialog({ ...dialog, open: false })}
        return_focus_fallback={() =>
          edit_button(dialog.index) ?? add_ref.current
        }
      />
    </>
  );
}

interface IPersonForm {
  person?: IPersonFv;
  on_save: (person: IPersonFv) => void;
  on_close: () => void;
}

interface IPersonDialogProps extends IPersonDialog, IPersonForm {
  /** see `Modal`'s `returnFocusFallback` */
  return_focus_fallback: () => HTMLElement | null;
}

function PersonDialog({
  open,
  index,
  return_focus_fallback,
  ...form
}: IPersonDialogProps) {
  const [dirty, set_dirty] = useState(false);
  return (
    <Modal
      open={open}
      onClose={form.on_close}
      // a stray click or Escape would drop what was typed and the uploaded id
      busy={dirty}
      returnFocusFallback={return_focus_fallback}
      classes="bg-popover"
    >
      <PersonForm key={index} {...form} on_dirty={set_dirty} />
    </Modal>
  );
}

function PersonForm({
  person,
  on_save,
  on_close,
  on_dirty,
}: IPersonForm & { on_dirty: (dirty: boolean) => void }) {
  const {
    control,
    register,
    handleSubmit,
    formState: { errors, isDirty },
  } = useForm<IPersonFv>({
    resolver: valibotResolver(person_fv),
    defaultValues: person ?? NO_PERSON,
  });
  const { field: id_doc } = useController({ control, name: "id_doc" });

  useEffect(() => {
    on_dirty(isDirty);
    return () => on_dirty(false);
  }, [isDirty, on_dirty]);

  return (
    <form onSubmit={handleSubmit(on_save)}>
      <div className="p-6 sm:p-8 grid gap-4">
        <h3 className="text-lg font-bold">
          {person ? "Edit person" : "Add a person"}
        </h3>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            {...register("name")}
            label="Full name"
            placeholder="e.g. Jane Doe"
            required
            autoComplete="off"
            error={errors.name?.message}
          />
          <Field
            {...register("role")}
            label="Title or role"
            placeholder="e.g. Program director"
            required
            error={errors.role?.message}
          />
        </div>
        <Field
          {...register("email")}
          type="email"
          label="Email"
          placeholder="e.g. jane@example.org"
          required
          error={errors.email?.message}
        />
        <FileDropzone
          ref={id_doc.ref}
          dropzone_name="Government ID"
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
          error={errors.id_doc?.message}
          upload={upload_document}
          view_href={doc_href}
          report_error={report_error}
        />
      </div>
      <Actions band>
        <button type="button" className="btn btn-secondary" onClick={on_close}>
          Cancel
        </button>
        <button
          type="submit"
          className="btn btn-primary"
          disabled={id_doc.value === "loading"}
        >
          Save
        </button>
      </Actions>
    </form>
  );
}
