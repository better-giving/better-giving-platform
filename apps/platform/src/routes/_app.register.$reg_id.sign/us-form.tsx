import { ExtLink, Field, Form as Frm, Select } from "@better-giving/ui";
import type { ReactNode } from "react";
import { states } from "#/constants/us-states";
import { doc_href } from "@/docs";
import type { IFsaDocs, IReg } from "@/reg";
import { SignActions, use_sign } from "./sign-actions";
import type { FV, Props } from "./types";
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
  const filled = Object.fromEntries(
    Object.entries(docs).filter(([, x]) => x)
  ) as IFsaDocs;
  // path b's number is optional, so a cleared one is sent to clear it
  if (o_type === "us-model-c") {
    filled.o_registration_number = fv.o_registration_number ?? "";
  }
  return filled;
};

/** the agreement of the u.s. fiscal sponsorship paths */
export function UsForm(props: Props) {
  const { reg } = props;
  const {
    entity_type,
    entity_types,
    jurisdiction,
    isDirty,
    handleSubmit,
    errors,
    register,
  } = use_rhf(props);
  const model_c = reg.o_type === "us-model-c";
  const { send, pending, refusal } = use_sign(reg);

  return (
    <Frm
      noValidate
      onSubmit={handleSubmit((fv) => send(docs_of(reg.o_type, fv), isDirty))}
    >
      <Section title="About the grantee">
        <div className="grid lg:grid-cols-2 gap-x-4 gap-y-6">
          <Field
            {...register("o_legal_name")}
            label="Legal name"
            required
            error={errors.o_legal_name?.message}
          />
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
            error={errors.o_legal_entity_type?.message}
          />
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
          {model_c && (
            <Field
              {...register("o_registration_number")}
              label="EIN or registration number"
              tooltip="Leave blank if there is none."
              error={errors.o_registration_number?.message}
            />
          )}
        </div>
        {model_c && entity_types.length === 1 && (
          <p className="text-sm text-gray-11 mt-4">
            Payouts go to a person, so the grantee is an unincorporated
            association.
          </p>
        )}
      </Section>

      <Section title="About the project">
        <div className="grid gap-6">
          <Field
            {...register("o_project_name")}
            label="Project name"
            placeholder="e.g. Clean Water for Texas Schools"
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
            label="Project locations"
            sub="Include the country for each location."
            placeholder="e.g. El Paso County, Texas, USA"
            required
            error={errors.o_project_locations?.message}
          />
          {model_c ? (
            <FromApplication reg={reg} />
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

      {model_c && (
        <Section title="W-9">
          <p className="text-sm text-gray-11">
            {reg.o_w9_doc_eid
              ? "Signed. If you change the legal name, entity type or number above, you'll sign a new one."
              : "You'll sign a W-9 with these details first. Then you'll come back here to sign the agreement."}
          </p>
        </Section>
      )}

      <SignActions
        pending={pending}
        refusal={refusal}
        label={
          model_c && !reg.o_w9_doc_eid ? "Continue to W-9" : "Sign agreement"
        }
      />
    </Frm>
  );
}

interface ISection {
  title: string;
  children: ReactNode;
}

function Section({ title, children }: ISection) {
  return (
    <section className="mt-10">
      <h3 className="text-lg mb-6">{title}</h3>
      {children}
    </section>
  );
}

/** path b's budget and people, as staff reviewed them */
function FromApplication({ reg }: Props) {
  const people = reg.o_responsible_individuals ?? [];
  return (
    <dl className="grid divide-y divide-hairline border-y border-hairline">
      <FromApplicationRow term="Expected budget for the next 12 months">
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
      </FromApplicationRow>
      <FromApplicationRow term="Responsible individuals">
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
      </FromApplicationRow>
    </dl>
  );
}

interface IFromApplicationRow {
  term: string;
  children: ReactNode;
}

function FromApplicationRow({ term, children }: IFromApplicationRow) {
  return (
    <div className="grid gap-1 py-4 text-sm">
      <dt className="font-medium">{term}</dt>
      <dd className="grid gap-1 min-w-0 wrap-anywhere">{children}</dd>
    </div>
  );
}
