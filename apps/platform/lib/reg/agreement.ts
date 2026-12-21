import type { IReg } from "./schema";

/** what the fiscal sponsorship agreement is filled with, read off a
 * registration whose agreement step is answered */
export interface IFsaAgreement {
  /** the grantee's legal name: the agreement's answer, else the org name */
  legal_name: string;
  entity_type: string;
  /** u.s. state or country the grantee is organized in */
  jurisdiction: string;
  /** ein or registration number; empty when a path b grantee has none */
  registration_number: string;
  project_name: string;
  project_purpose: string;
  project_activities: string;
  project_locations: string;
  project_budget_summary: string;
  project_individuals: string;
  project_public_results: string;
  /** the 2024 template's single project field: attachment a as text, or the
   * single description a registration answered before attachment a */
  project_description: string;
}

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

/** path b's budget, from its project step */
export const budget_summary_of = (r: IReg): string => {
  if (r.o_budget_doc)
    return "See the budget document uploaded to Better Giving.";
  if (r.o_budget_amount == null) return "";
  const amount = `${usd.format(r.o_budget_amount)} for the next 12 months.`;
  return r.o_budget_costs
    ? `${amount} Main costs: ${r.o_budget_costs}`
    : amount;
};

/** path b's responsible individuals, from its project step */
export const individuals_of = (r: IReg): string =>
  (r.o_responsible_individuals ?? [])
    .map((p) => `${p.name}, ${p.role} (${p.email})`)
    .join("; ");

export const agreement_of = (r: IReg): IFsaAgreement => {
  const model_c = r.o_type === "us-model-c";
  const a = {
    legal_name: r.o_legal_name || r.o_name || "",
    entity_type: r.o_legal_entity_type ?? "",
    jurisdiction: r.o_jurisdiction || r.o_hq_country || "",
    registration_number:
      (r.o_type === "us-npo-no-irs-letter"
        ? r.o_ein
        : r.o_registration_number || r.o_ein) ?? "",
    project_name: r.o_project_name ?? "",
    project_purpose: r.o_project_purpose ?? "",
    project_activities: r.o_project_activities ?? "",
    project_locations: r.o_project_locations ?? "",
    project_budget_summary: model_c
      ? budget_summary_of(r)
      : (r.o_project_budget_summary ?? ""),
    project_individuals: model_c
      ? individuals_of(r)
      : (r.o_project_individuals ?? ""),
    project_public_results: r.o_results_publication ?? "",
  };
  const attachment = [
    ["Project name", a.project_name],
    ["Purpose", a.project_purpose],
    ["Main activities", a.project_activities],
    ["Countries and locations", a.project_locations],
    ["Expected budget for the next 12 months", a.project_budget_summary],
    ["Responsible individuals", a.project_individuals],
    ["How results are made public", a.project_public_results],
  ]
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
  return {
    ...a,
    project_description: a.project_name
      ? attachment
      : (r.o_project_description ?? ""),
  };
};
