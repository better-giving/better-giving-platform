import {
  Actions,
  ExtLink,
  Field,
  FileDropzone,
  Form as Frm,
  Label,
  LoadText,
  Select,
} from "@better-giving/ui";
import { SquareArrowOutUpRight } from "lucide-react";
import { type ReactNode, type SubmitEventHandler, useState } from "react";
import { Link, useFetcher, useNavigate } from "react-router";
import { CountryCombo } from "#/components/country-combo";
import { states } from "#/constants/us-states";
import { upload_document } from "#/helpers/upload-file";
import { doc_href } from "@/docs";
import { report_error } from "@/errors/report";
import type { IFsaDocs, IReg } from "@/reg";
import { before_fsa, steps } from "@/reg/routes";
import {
  awaiting_fsa_review,
  fs_details_type,
  may_pay_person,
} from "@/reg/schema";
import { type FV, fileSpec, type Props } from "./types";
import { use_rhf } from "./use-rhf";

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

/** the answers this org type sends, without the ones left blank */
const docs_of = (o_type: IReg["o_type"], fv: FV): IFsaDocs => {
  const docs: IFsaDocs = {
    o_legal_name: fv.o_legal_name,
    o_legal_entity_type: fv.o_legal_entity_type,
    o_jurisdiction: fv.o_jurisdiction,
    o_project_name: fv.o_project_name,
    o_project_purpose: fv.o_project_purpose,
    o_project_activities: fv.o_project_activities,
    o_project_locations: fv.o_project_locations,
    o_results_publication: fv.o_results_publication,
  };
  if (o_type !== "us-model-c") {
    docs.o_project_budget_summary = fv.o_project_budget_summary;
    docs.o_project_individuals = fv.o_project_individuals;
  }
  if (o_type === "other") {
    docs.o_registration_number = fv.o_registration_number;
    docs.r_proof_of_identity = fv.proof_of_identity;
    docs.o_proof_of_reg = fv.proof_of_reg;
  }
  const filled = Object.fromEntries(
    Object.entries(docs).filter(([, x]) => x)
  ) as IFsaDocs;
  // path b's number is optional, so a cleared one is sent to clear it
  if (o_type === "us-model-c") {
    filled.o_registration_number = fv.o_registration_number ?? "";
  }
  return filled;
};

export function FsaForm(props: Props) {
  const { reg } = props;
  const {
    poi,
    por,
    entity_type,
    entity_types,
    jurisdiction,
    isDirty,
    handleSubmit,
    errors,
    register,
  } = use_rhf(props);
  const is_uploading = poi.value === "loading" || por.value === "loading";
  const model_c = reg.o_type === "us-model-c";
  const other = reg.o_type === "other";
  const needs_review =
    fs_details_type(reg.o_type) && (!reg.fsa_released_at || isDirty);
  const waiting = awaiting_fsa_review(reg) && !isDirty;
  const entity_issue =
    model_c &&
    reg.o_payout_holder_type === "person" &&
    !may_pay_person(entity_type.value)
      ? "Only an unincorporated group can be paid to a responsible individual's account. Select Back and choose the legal name under Payouts."
      : !other && entity_type.value && !entity_types.includes(entity_type.value)
        ? "Choose an entity type for this application."
        : undefined;

  const fetcher = useFetcher();
  const [is_redirecting, set_is_redirecting] = useState(false);
  const is_submitting = fetcher.state !== "idle";

  //use separate state to show redirection
  const navigate = useNavigate();

  const busy = is_submitting || is_redirecting || is_uploading;
  const save = handleSubmit((fv) => {
    fetcher.submit(docs_of(reg.o_type, fv), {
      encType: "application/json",
      method: "POST",
      action: "fsa",
    });
  });

  const submit: SubmitEventHandler<HTMLFormElement> = (event) => {
    event.preventDefault();
    if (busy || entity_issue || waiting) return;
    if (needs_review) return save(event);

    // an existing packet may have only a project description, without attachment a.
    //signed agreement and user didn't change any answers
    if (!isDirty && reg.o_fsa_signed_doc_url) {
      return navigate(`../${steps.banking}`);
    }

    //existing url and user doesn't change any answers
    if (!isDirty && reg.o_fsa_signing_url) {
      set_is_redirecting(true);
      window.location.href = reg.o_fsa_signing_url;
      return;
    }

    return save(event);
  };

  return (
    <Frm className="w-full" noValidate onSubmit={submit}>
      <h2 className="text-xl mb-2">
        {needs_review
          ? "Fiscal sponsorship review"
          : "Fiscal sponsorship agreement"}
      </h2>
      <p className="text-sm text-gray-11">
        {waiting
          ? "Your application is saved and awaiting review. Return here to sign once Better Giving confirms you can continue."
          : needs_review
            ? "Submit these details for review before you can sign the agreement."
            : "These details go into your agreement. Check them, then sign."}
      </p>

      <Section
        title={needs_review ? "About the applicant" : "About the grantee"}
        sub={
          needs_review
            ? "Use the legal name of the person or organization applying."
            : "The person or group the agreement is with."
        }
      >
        <div className="grid lg:grid-cols-2 gap-x-4 gap-y-6">
          <Field
            {...register("o_legal_name")}
            label="Legal name"
            required
            error={errors.o_legal_name?.message}
          />
          {other ? (
            <Field
              {...entity_type}
              label="Entity type"
              required
              tooltip="As it appears on your registration or organizing document."
              placeholder="e.g. Nonprofit Organization"
              error={errors.o_legal_entity_type?.message}
            />
          ) : (
            <Select<string>
              ref={entity_type.ref}
              value={entity_type.value || undefined}
              onChange={entity_type.onChange}
              required
              label="Entity type"
              placeholder="Select a type"
              classes={{
                button: "[&>svg]:size-3.5",
                options: "text-sm",
                label: "mb-1!",
              }}
              options={entity_types}
              option_disp={(t) => t}
              error={entity_issue ?? errors.o_legal_entity_type?.message}
            />
          )}
          {other ? (
            <CountryCombo
              ref={jurisdiction.ref}
              classes={{ control: "[&_svg]:size-3.5", label: "mb-1!" }}
              value={jurisdiction.value || undefined}
              on_change={(c) => jurisdiction.onChange(c ?? "")}
              required
              clearable
              label="Organized under the laws of"
              error={errors.o_jurisdiction?.message}
            />
          ) : (
            <Select<string>
              ref={jurisdiction.ref}
              value={jurisdiction.value || undefined}
              onChange={jurisdiction.onChange}
              required
              label="Organized under the laws of"
              placeholder="Select a state"
              classes={{
                button: "[&>svg]:size-3.5",
                options: "text-sm",
                label: "mb-1!",
              }}
              options={states}
              option_disp={(s) => s}
              error={errors.o_jurisdiction?.message}
            />
          )}
          {other && (
            <Field
              {...register("o_registration_number")}
              label="Registration number"
              required
              placeholder="e.g. 1234567"
              error={errors.o_registration_number?.message}
            />
          )}
          {model_c && (
            <Field
              {...register("o_registration_number")}
              label="EIN or registration number"
              tooltip="Optional. Leave blank if the group has none."
              error={errors.o_registration_number?.message}
            />
          )}
        </div>

        {other && (
          <>
            <FileDropzone
              ref={poi.ref}
              dropzone_name="Government issued ID"
              classes="mt-8"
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
            <FileDropzone
              ref={por.ref}
              dropzone_name="Proof of registration"
              classes="mt-8"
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
          </>
        )}
      </Section>

      <Section
        title={needs_review ? "About the project" : "Attachment A: the project"}
        sub={
          needs_review
            ? "Better Giving will review these details before you can sign."
            : "This page is attached to your agreement."
        }
      >
        <div className="grid gap-6">
          <Field
            {...register("o_project_name")}
            label="Project name"
            placeholder={
              other
                ? "e.g. Clean Water for Kisumu Schools"
                : "e.g. Clean Water for Texas Schools"
            }
            required
            error={errors.o_project_name?.message}
          />
          <Field
            {...register("o_project_purpose")}
            type="textarea"
            label="Purpose"
            rows={3}
            placeholder="e.g. Give children at five rural schools safe drinking water, so fewer miss class from illness."
            required
            error={errors.o_project_purpose?.message}
          />
          <Field
            {...register("o_project_activities")}
            type="textarea"
            label="Main activities"
            rows={3}
            placeholder="e.g. Drill wells, install hand pumps, and train school staff to maintain them."
            required
            error={errors.o_project_activities?.message}
          />
          <Field
            {...register("o_project_locations")}
            label={other ? "Countries and locations" : "Project locations"}
            sub={other ? undefined : "Include the country for each location."}
            placeholder={
              other
                ? "e.g. Kenya: Kisumu and Siaya counties"
                : "e.g. El Paso County, Texas, USA"
            }
            required
            error={errors.o_project_locations?.message}
          />
          {model_c ? (
            <FromProject reg={reg} />
          ) : (
            <>
              <Field
                {...register("o_project_budget_summary")}
                type="textarea"
                label="Expected budget for the next 12 months"
                sub="The amount in U.S. dollars and the main costs."
                rows={3}
                placeholder="e.g. $40,000: $25,000 for wells and pumps, $10,000 for staff, $5,000 for training."
                required
                error={errors.o_project_budget_summary?.message}
              />
              <Field
                {...register("o_project_individuals")}
                type="textarea"
                label="Responsible individuals"
                sub="Name, role and email of each person who runs the project."
                rows={4}
                placeholder={
                  "e.g. Jane Doe, Director, jane@example.org\nJohn Smith, Treasurer, john@example.org"
                }
                required
                error={errors.o_project_individuals?.message}
              />
            </>
          )}
          <Field
            {...register("o_results_publication")}
            type="textarea"
            label="How results are made public"
            sub="Where you share them and how often."
            rows={3}
            placeholder="e.g. A yearly report with photos and costs, on our website and Facebook page."
            required
            error={errors.o_results_publication?.message}
          />
        </div>
      </Section>

      {!needs_review && reg.o_fsa_signed_doc_url ? (
        <ExtLink
          href={reg.o_fsa_signed_doc_url}
          className="text-sm link flex items-center gap-2 mt-8"
        >
          <SquareArrowOutUpRight className="size-3.5 shrink-0" />
          <span>Signed fiscal sponsorship agreement</span>
        </ExtLink>
      ) : null}

      <Actions classes="mt-8">
        <Link
          aria-disabled={busy}
          onClick={busy ? (event) => event.preventDefault() : undefined}
          to={`../${before_fsa(reg.o_type)}`}
          className="min-w-32 btn-secondary btn"
        >
          Back
        </Link>
        <button
          disabled={busy || !!entity_issue || waiting}
          type="submit"
          className="min-w-32 btn btn-primary"
        >
          <LoadText
            is_loading={is_submitting || is_redirecting}
            text={is_submitting ? "Submitting.." : "Redirecting.."}
          >
            {waiting
              ? "Awaiting review"
              : needs_review
                ? "Submit for review"
                : reg.o_fsa_signed_doc_url
                  ? "Continue"
                  : "Sign"}
          </LoadText>
        </button>
      </Actions>
    </Frm>
  );
}

interface ISection {
  title: string;
  sub: string;
  children: ReactNode;
}

function Section({ title, sub, children }: ISection) {
  return (
    <section className="mt-10">
      <h3 className="text-lg mb-1">{title}</h3>
      <p className="text-sm text-gray-11 mb-6">{sub}</p>
      {children}
    </section>
  );
}

/** path b's budget and people, as its project step holds them */
function FromProject({ reg }: Props) {
  const people = reg.o_responsible_individuals ?? [];
  return (
    <dl className="grid divide-y divide-hairline border-y border-hairline">
      <FromProjectRow term="Expected budget for the next 12 months">
        {reg.o_budget_doc ? (
          <ExtLink href={doc_href(reg.o_budget_doc)} className="link">
            Budget document
          </ExtLink>
        ) : (
          <>
            <p>
              {reg.o_budget_amount != null
                ? `${usd.format(reg.o_budget_amount)} USD`
                : ""}
            </p>
            {reg.o_budget_costs && (
              <p className="text-gray-11 whitespace-pre-line">
                {reg.o_budget_costs}
              </p>
            )}
          </>
        )}
      </FromProjectRow>
      <FromProjectRow term="Responsible individuals">
        <ul className="grid gap-2">
          {people.map((p, i) => (
            <li key={i}>
              <p>
                {p.name} · {p.role}
              </p>
              <p className="text-gray-11">{p.email}</p>
            </li>
          ))}
        </ul>
      </FromProjectRow>
    </dl>
  );
}

interface IFromProjectRow {
  term: string;
  children: ReactNode;
}

function FromProjectRow({ term, children }: IFromProjectRow) {
  return (
    <div className="grid gap-1 py-4 text-sm">
      <dt className="font-medium">{term}</dt>
      <dd className="flex items-start justify-between gap-4">
        <div className="grid gap-1 min-w-0 wrap-anywhere">{children}</div>
        <Link
          to={`../${steps.fs_details}`}
          aria-label={`Edit in Project: ${term}`}
          className="link shrink-0"
        >
          Edit in Project
        </Link>
      </dd>
    </div>
  );
}
