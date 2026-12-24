import { describe, expect, it } from "vitest";
import { agreement_of, budget_summary_of, individuals_of } from "./agreement";
import type { IReg } from "./schema";

const base: IReg = {
  id: "reg-1",
  r_id: "applicant@example.com",
  status: "01",
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
};

const reg = (...parts: Partial<IReg>[]): IReg =>
  Object.assign({}, base, ...parts);

describe("budget_summary_of", () => {
  it("points at the uploaded budget document when one is stored", () => {
    expect(
      budget_summary_of(
        reg({
          o_budget_doc: "r2://private/docs/u-1/budget.pdf",
          o_budget_amount: 48000,
          o_budget_costs: "Rent help",
        })
      )
    ).toBe("See the budget document uploaded to Better Giving.");
  });

  it("states the amount and main costs for the next 12 months", () => {
    expect(
      budget_summary_of(
        reg({ o_budget_amount: 48000, o_budget_costs: "Rent help" })
      )
    ).toBe("$48,000 for the next 12 months. Main costs: Rent help");
  });

  it("states the amount alone when no costs are given", () => {
    expect(budget_summary_of(reg({ o_budget_amount: 48000 }))).toBe(
      "$48,000 for the next 12 months."
    );
  });

  it("is empty when no budget was answered", () => {
    expect(budget_summary_of(reg({}))).toBe("");
  });
});

describe("individuals_of", () => {
  it("joins each person as name, role and email", () => {
    expect(
      individuals_of(
        reg({
          o_responsible_individuals: [
            {
              name: "Maria Lopez",
              role: "Organizer",
              email: "maria@westsidetenants.org",
              id_doc: "r2://private/docs/u-1/maria-id.pdf",
            },
            {
              name: "Sam Chen",
              role: "Treasurer",
              email: "sam@westsidetenants.org",
              id_doc: "r2://private/docs/u-1/sam-id.pdf",
            },
          ],
        })
      )
    ).toBe(
      "Maria Lopez, Organizer (maria@westsidetenants.org); Sam Chen, Treasurer (sam@westsidetenants.org)"
    );
  });

  it("is empty when nobody is responsible yet", () => {
    expect(individuals_of(reg({}))).toBe("");
  });
});

const attachment = {
  o_project_name: "Clean Wells",
  o_project_purpose: "Safe water for rural schools",
  o_project_activities: "Drilling and upkeep",
  o_project_locations: "Kenya",
  o_results_publication: "Yearly report on our website",
} as const;

describe("agreement_of", () => {
  it("reads path a's registration number off its ein", () => {
    const a = agreement_of(
      reg({
        o_type: "us-npo-no-irs-letter",
        o_legal_name: "Hope Water Inc.",
        o_name: "Hope Water",
        o_legal_entity_type: "Nonprofit Corporation",
        o_jurisdiction: "Texas",
        o_hq_country: "United States",
        o_ein: "123456789",
        ...attachment,
        o_project_budget_summary: "$12,000 for the next 12 months.",
        o_project_individuals: "Ada Lovelace, Director (ada@example.org)",
        o_project_description: "legacy description",
      })
    );

    expect(a).toEqual({
      legal_name: "Hope Water Inc.",
      entity_type: "Nonprofit Corporation",
      jurisdiction: "Texas",
      registration_number: "123456789",
      project_name: "Clean Wells",
      project_purpose: "Safe water for rural schools",
      project_activities: "Drilling and upkeep",
      project_locations: "Kenya",
      project_budget_summary: "$12,000 for the next 12 months.",
      project_individuals: "Ada Lovelace, Director (ada@example.org)",
      project_public_results: "Yearly report on our website",
      project_description:
        "Project name: Clean Wells\n" +
        "Purpose: Safe water for rural schools\n" +
        "Main activities: Drilling and upkeep\n" +
        "Countries and locations: Kenya\n" +
        "Expected budget for the next 12 months: $12,000 for the next 12 months.\n" +
        "Responsible individuals: Ada Lovelace, Director (ada@example.org)\n" +
        "How results are made public: Yearly report on our website",
    });
  });

  it("reads path b's budget, people and regnum off its project step", () => {
    const a = agreement_of(
      reg({
        o_type: "us-model-c",
        o_name: "Westside Tenants Mutual Aid",
        o_legal_entity_type: "Unincorporated association",
        o_hq_country: "United States",
        o_registration_number: "mc-99",
        // the agreement step's typed fields must not win for model c
        o_project_budget_summary: "typed summary",
        o_project_individuals: "typed individuals",
        ...attachment,
        o_budget_amount: 48000,
        o_budget_costs: "Rent help",
        o_responsible_individuals: [
          {
            name: "Maria Lopez",
            role: "Organizer",
            email: "maria@westsidetenants.org",
            id_doc: "r2://private/docs/u-1/maria-id.pdf",
          },
        ],
        o_project_description: "legacy description",
      })
    );

    expect(a.legal_name).toBe("Westside Tenants Mutual Aid");
    expect(a.jurisdiction).toBe("United States");
    expect(a.registration_number).toBe("mc-99");
    expect(a.project_budget_summary).toBe(
      "$48,000 for the next 12 months. Main costs: Rent help"
    );
    expect(a.project_individuals).toBe(
      "Maria Lopez, Organizer (maria@westsidetenants.org)"
    );
    expect(a.project_description).toContain(
      "Expected budget for the next 12 months: $48,000 for the next 12 months. Main costs: Rent help"
    );
    expect(a.project_description).toContain(
      "Responsible individuals: Maria Lopez, Organizer (maria@westsidetenants.org)"
    );
  });

  it("leaves the registration number empty when a path b grantee has none", () => {
    const a = agreement_of(
      reg({ o_type: "us-model-c", o_name: "Westside Tenants Mutual Aid" })
    );

    expect(a.registration_number).toBe("");
  });

  it("leaves unanswered attachment lines out of the description", () => {
    const a = agreement_of(
      reg({
        o_type: "us-npo-no-irs-letter",
        o_ein: "123456789",
        o_project_name: "Clean Wells",
        o_project_purpose: "Safe water for rural schools",
      })
    );

    expect(a.project_description).toBe(
      "Project name: Clean Wells\nPurpose: Safe water for rural schools"
    );
  });

  it("falls back to the project description when no project name is set", () => {
    const a = agreement_of(
      reg({
        o_type: "other",
        o_legal_name: "Hope Water Inc.",
        o_legal_entity_type: "Nonprofit Corporation",
        o_jurisdiction: "Kenya",
        o_registration_number: "abc123",
        o_project_purpose: "Safe water for rural schools",
        o_project_description: "Providing humanitarian aid globally",
      })
    );

    expect(a.registration_number).toBe("abc123");
    expect(a.project_description).toBe("Providing humanitarian aid globally");
  });
});
