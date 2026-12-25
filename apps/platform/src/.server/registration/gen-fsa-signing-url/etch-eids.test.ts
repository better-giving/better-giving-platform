import { describe, expect, test, vi } from "vitest";
import type { IFsaAgreement, IFsaSigner } from "@/reg";

vi.mock("$/env", () => ({ anvil: { fsa_2026_template_id: "tpl-2026" } }));
vi.mock("$/kit/anvil", () => ({ anvil: {} }));

import { fsa_fill } from "./etch-eids";

const agreement: IFsaAgreement = {
  legal_name: "Hope Water Inc.",
  entity_type: "Nonprofit Corporation",
  jurisdiction: "Texas",
  registration_number: "12-3456789",
  project_name: "Clean Wells",
  project_purpose: "Safe water for rural schools",
  project_activities: "Drilling and upkeep",
  project_locations: "Kenya",
  project_budget_summary: "$12,000 for the next 12 months.",
  project_individuals: "Ada Lovelace, Director (ada@example.org)",
  project_public_results: "Yearly report on our website",
  project_description: "Project name: Clean Wells",
};

const signer: IFsaSigner = {
  first_name: "Ada",
  last_name: "Lovelace",
  email: "ada@example.org",
  role: "Director",
  org_hq_country: "United States",
  agreement,
} as IFsaSigner;

const NOW = new Date("2026-12-21T12:00:00Z");

describe("fsa_fill", () => {
  test("the 2026 template takes attachment a field by field", () => {
    expect(fsa_fill(signer, true, NOW)).toEqual({
      dateDay: "21",
      dateMonth: "December",
      dateYear: "2026",
      dateFull: "Dec 21, 2026",
      orgName: "Hope Water Inc.",
      orgLegalEntity: "Nonprofit Corporation",
      granteeTitle: "Director",
      granteeName: { firstName: "Ada", mi: "", lastName: "Lovelace" },
      orgJurisdiction: "Texas",
      orgRegistrationNumber: "12-3456789",
      projectName: "Clean Wells",
      projectPurpose: "Safe water for rural schools",
      projectActivities: "Drilling and upkeep",
      projectLocations: "Kenya",
      projectBudgetSummary: "$12,000 for the next 12 months.",
      projectResponsibleIndividuals: "Ada Lovelace, Director (ada@example.org)",
      projectPublicResults: "Yearly report on our website",
    });
  });

  test("the 2024 template takes attachment a as one project description", () => {
    expect(fsa_fill(signer, false, NOW)).toEqual({
      dateDay: "21",
      dateMonth: "December",
      dateYear: "2026",
      dateFull: "Dec 21, 2026",
      orgName: "Hope Water Inc.",
      orgLegalEntity: "Nonprofit Corporation",
      granteeTitle: "Director",
      granteeName: { firstName: "Ada", mi: "", lastName: "Lovelace" },
      orgHq: "United States",
      projectDescription: "Project name: Clean Wells",
    });
  });
});
