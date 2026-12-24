import { describe, expect, it } from "vitest";
import { Progress } from "./progress";
import { type IReg, payout_holder_name } from "./schema";

const base: IReg = {
  id: "reg-1",
  r_id: "applicant@example.com",
  status: "01",
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
};

/** step 1 */
const contact = {
  r_first_name: "Jane",
  r_last_name: "Doe",
  o_name: "Test Org",
  r_org_role: "ceo",
  rm: "search-engines",
} as const;

/** step 2 */
const org = {
  o_website: "https://example.com",
  o_designation: "Charity",
} as const;

/** seeded on the first screen, never re-asked */
const us_identity = {
  o_type: "501c3",
  o_ein: "123456789",
  o_hq_country: "United States",
} as const;

const intl_identity = {
  o_type: "other",
  o_hq_country: "Canada",
  o_registration_number: "abc123",
} as const;

/** step 3 — only reachable with `o_type: "other"` */
const fsa_docs = {
  r_proof_of_identity: "https://example.com/id.pdf",
  o_proof_of_reg: "https://example.com/reg.pdf",
  o_project_description: "aid work",
  o_legal_entity_type: "Nonprofit Corporation",
  o_fsa_signing_url: "https://anvil.test/sign",
  o_fsa_signed_doc_url: "https://example.com/signed.pdf",
} as const;

/** step 4 */
const banking = {
  o_bank_id: "999",
  o_bank_statement: "https://example.com/bank.pdf",
} as const;

const reg = (...parts: Partial<IReg>[]): IReg =>
  Object.assign({}, base, ...parts);

/** with `STRIPE_CONNECT_ROUTING` on unless a case turns it off */
const progress = (r: IReg, routing_on = true) => new Progress(r, routing_on);

describe("Progress.step", () => {
  it("starts a fresh application on contact", () => {
    expect(progress(reg(us_identity)).step).toBe(1);
  });

  it("moves to organization once contact is complete", () => {
    expect(progress(reg(us_identity, contact)).step).toBe(2);
  });

  it("holds an international org at the agreement until it is signed", () => {
    expect(progress(reg(intl_identity, contact, org)).step).toBe(3);

    const { o_fsa_signed_doc_url: _, ...unsigned } = fsa_docs;
    expect(progress(reg(intl_identity, contact, org, unsigned)).step).toBe(3);
  });

  it("moves an international org to banking once the agreement is signed", () => {
    const r = progress(reg(intl_identity, contact, org, fsa_docs));
    expect(r.step).toBe(4);
  });

  it("reaches review from either branch once banking is done", () => {
    expect(progress(reg(us_identity, contact, org, banking)).step).toBe(5);
    expect(
      progress(reg(intl_identity, contact, org, fsa_docs, banking)).step
    ).toBe(5);
  });

  // without `reg_new`'s seeded country a 501(c)(3) strands at 2, silently
  it("strands a 501(c)(3) at organization when hq country was never seeded", () => {
    const { o_hq_country: _, ...no_country } = us_identity;
    expect(progress(reg(no_country, contact, org, banking)).step).toBe(2);
  });
});

/** the agreement step of a u.s. fiscal sponsorship path */
const grantee = {
  o_legal_name: "Hope Water Inc.",
  o_legal_entity_type: "Nonprofit corporation",
  o_jurisdiction: "Texas",
  o_project_name: "Clean Wells",
  o_project_purpose: "Safe water",
  o_project_activities: "Drilling",
  o_project_locations: "Kenya",
  o_results_publication: "Yearly report",
} as const;

/** typed on the agreement by path a; path b's come from its project step */
const typed_budget_people = {
  o_project_budget_summary: "$12,000",
  o_project_individuals: "Ada Lovelace, Director",
} as const;

const signed = {
  fsa_review_requested_at: "2026-12-23T10:00:00.000Z",
  fsa_released_at: "2026-12-23T11:00:00.000Z",
  o_fsa_signing_url: "https://anvil.test/sign",
  o_fsa_signed_doc_url: "https://example.com/signed.pdf",
} as const;

const path_a = {
  o_type: "us-npo-no-irs-letter",
  o_hq_country: "United States",
  o_ein: "123456789",
} as const;
const path_a_docs = {
  o_incorporation_state: "Texas",
  o_articles_of_incorporation: "r2://private/docs/u-1/articles.pdf",
  o_good_standing_cert: "r2://private/docs/u-1/good-standing.pdf",
  o_ein_letter: "r2://private/docs/u-1/cp575.pdf",
} as const;

const path_b = {
  o_type: "us-model-c",
  o_hq_country: "United States",
} as const;
const individual = {
  ...grantee,
  o_legal_entity_type: "Individual",
  o_legal_name: "Ada Lovelace",
} as const;
const person = {
  name: "Ada Lovelace",
  role: "Director",
  email: "ada@example.org",
  id_doc: "r2://private/docs/u-1/id.pdf",
};
const path_b_project: Partial<IReg> = {
  o_responsible_individuals: [person],
  o_w9_doc_eid: "w9-doc",
  o_budget_amount: 12000,
  o_payout_holder_type: "person",
  o_payout_holder_name: "Ada Lovelace",
};

describe("Progress — fiscal sponsorship paths", () => {
  it.each([
    [path_a, path_a_docs, "Corporation"],
    [path_a, path_a_docs, "Individual"],
    [path_b, path_b_project, "Nonprofit corporation"],
    [path_b, path_b_project, "Trust"],
  ] as const)(
    "refuses an entity outside its U.S. path (%s, %s, %s)",
    (path, details, o_legal_entity_type) => {
      const r = progress(
        reg(
          path,
          contact,
          org,
          details,
          grantee,
          typed_budget_people,
          signed,
          banking,
          {
            o_legal_entity_type,
            o_payout_holder_type: "grantee",
            o_payout_holder_name: null,
          }
        )
      );
      expect(r.fs_details).toBeDefined();
      expect(r.docs_fsa).toBeUndefined();
      expect(r.step).toBe(3);
    }
  );

  it.each(Object.keys(path_a_docs) as (keyof typeof path_a_docs)[])(
    "holds path a at the agreement without its %s",
    (key) => {
      const r = progress(
        reg(
          path_a,
          contact,
          org,
          path_a_docs,
          grantee,
          typed_budget_people,
          signed,
          { [key]: undefined }
        )
      );
      expect(r.fs_details).toBeUndefined();
      expect(r.step).toBe(3);
    }
  );

  it.each([
    [path_a, path_a_docs, grantee],
    [
      path_b,
      { ...path_b_project, o_payout_holder_type: "grantee" },
      individual,
    ],
  ] as const)(
    "keeps unreleased %o at the agreement even with a stored packet and bank",
    (path, details, entity) => {
      const r = progress(
        reg(
          path,
          contact,
          org,
          details,
          entity,
          typed_budget_people,
          signed,
          banking,
          { fsa_released_at: null }
        )
      );
      expect(r.docs_fsa).toBeDefined();
      expect(r.fsa_url).toBeUndefined();
      expect(r.banking).toBeUndefined();
      expect(r.step).toBe(3);
    }
  );

  it("moves path a to banking once documents and agreement are done", () => {
    const r = progress(
      reg(
        path_a,
        contact,
        org,
        path_a_docs,
        grantee,
        typed_budget_people,
        signed
      )
    );
    expect(r.docs_fsa).toMatchObject({ o_registration_number: "123456789" });
    expect(r.step).toBe(4);
  });

  it.each(["o_project_budget_summary", "o_project_individuals"] as const)(
    "holds path a at the agreement without %s",
    (key) => {
      const application = reg(
        path_a,
        contact,
        org,
        path_a_docs,
        grantee,
        typed_budget_people,
        signed
      );
      const r = progress({ ...application, [key]: undefined });
      expect(r.docs_fsa).toBeUndefined();
      expect(r.step).toBe(3);
    }
  );

  it.each(["Individual", "Corporation", "Limited liability company"])(
    "keeps a %s with a responsible individual's account at the agreement",
    (o_legal_entity_type) => {
      const r = progress(
        reg(path_b, contact, org, path_b_project, grantee, signed, banking, {
          o_legal_entity_type,
        })
      );
      expect(r.fs_details).toBeDefined();
      expect(r.docs_fsa).toBeUndefined();
      expect(r.step).toBe(3);
    }
  );

  it.each([
    "Individual",
    "Unincorporated association",
    "Corporation",
    "Limited liability company",
  ])(
    "pays a grantee (%s) to an account in its own legal name",
    (o_legal_entity_type) => {
      const application = reg(
        path_b,
        contact,
        org,
        path_b_project,
        grantee,
        signed,
        banking,
        {
          o_legal_entity_type,
          o_payout_holder_type: "grantee",
          o_payout_holder_name: null,
        }
      );
      expect(progress(application).step).toBe(5);
      expect(payout_holder_name(application)).toBe(grantee.o_legal_name);
      expect(
        payout_holder_name({ ...application, o_legal_name: undefined })
      ).toBeUndefined();
    }
  );

  it("holds path b until every responsible person has an id", () => {
    const r = progress(
      reg(path_b, contact, org, individual, signed, {
        ...path_b_project,
        o_responsible_individuals: [person, { ...person, id_doc: "" }],
      })
    );
    expect(r.fs_details).toBeUndefined();
    expect(r.step).toBe(3);
  });

  it("holds path b while it names no responsible individual", () => {
    const r = progress(
      reg(path_b, contact, org, individual, signed, {
        ...path_b_project,
        o_responsible_individuals: [],
        // a person's account would be refused for naming nobody listed
        o_payout_holder_type: "grantee",
      })
    );
    expect(r.fs_details).toBeUndefined();
    expect(r.step).toBe(3);
  });

  it("requires a budget document when a project has no typed amount", () => {
    const application = reg(
      path_b,
      contact,
      org,
      path_b_project,
      individual,
      signed,
      {
        o_payout_holder_type: "grantee",
        o_budget_amount: undefined,
      }
    );
    expect(progress(application).step).toBe(3);
    expect(
      progress({
        ...application,
        o_budget_doc: "r2://private/docs/u-1/budget.pdf",
      }).step
    ).toBe(4);
  });

  it("accepts a project for review before the W-9, but never opens banking", () => {
    const r = progress(
      reg(path_b, contact, org, individual, path_b_project, {
        o_w9_doc_eid: null,
        o_payout_holder_type: "grantee",
        o_payout_holder_name: null,
      })
    );
    expect(r.docs_fsa).toBeDefined();
    expect(r.fsa_url).toBeUndefined();
    expect(r.step).toBe(3);
  });

  it("requires a signed W-9 after staff release", () => {
    const r = progress(
      reg(path_b, contact, org, individual, signed, {
        ...path_b_project,
        o_w9_doc_eid: undefined,
      })
    );
    expect(r.fs_details).toBeUndefined();
  });

  it("pays an unincorporated group to the responsible individual it chose", () => {
    const application = reg(
      path_b,
      contact,
      org,
      path_b_project,
      grantee,
      signed,
      banking,
      { o_legal_entity_type: "Unincorporated association" }
    );
    expect(progress(application).step).toBe(5);
    expect(payout_holder_name(application)).toBe(person.name);
  });

  it.each([
    ["person", contact.o_name],
    ["person", undefined],
    [undefined, person.name],
  ] as const)(
    "rejects a payout choice with no holder type, or a person who isn't a responsible individual (%s, %s)",
    (o_payout_holder_type, o_payout_holder_name) => {
      const r = progress(
        reg(path_b, contact, org, path_b_project, {
          o_payout_holder_type,
          o_payout_holder_name,
        })
      );
      expect(r.fs_details).toBeUndefined();
    }
  );

  it.each([
    "r_proof_of_identity",
    "o_proof_of_reg",
    "o_registration_number",
    "o_legal_entity_type",
  ] as const)("holds `other` at the agreement without its %s", (key) => {
    const complete = reg(intl_identity, contact, org, fsa_docs);
    expect(progress(complete).docs_fsa).toBeDefined();

    const r = progress({ ...complete, [key]: undefined });
    expect(r.docs_fsa).toBeUndefined();
    expect(r.step).toBe(3);
  });

  it("holds `other` with no project description until attachment a is answered", () => {
    const { o_project_description: _, ...no_description } = fsa_docs;
    const { o_project_purpose: __, ...partial } = grantee;
    expect(
      progress(
        reg(
          intl_identity,
          contact,
          org,
          no_description,
          partial,
          typed_budget_people
        )
      ).step
    ).toBe(3);
    expect(
      progress(
        reg(
          intl_identity,
          contact,
          org,
          no_description,
          grantee,
          typed_budget_people,
          { o_legal_entity_type: "Foreign charity" }
        )
      ).step
    ).toBe(4);
  });
});

describe("Progress.steps", () => {
  it("marks the agreement done for a 501(c)(3) that never signs one", () => {
    const r = progress(reg(us_identity, contact, org, banking));
    expect(r.steps).toEqual([true, true, true, true]);
  });

  it("leaves the agreement pending for an unsigned international org", () => {
    const r = progress(reg(intl_identity, contact, org));
    expect(r.steps).toEqual([true, true, false, false]);
  });
});

describe("Progress.banking", () => {
  const stripe = { o_stripe_account_id: "acct_123" } as const;

  it("is done with a connected stripe account and no bank", () => {
    const r = progress(reg(us_identity, contact, org, stripe));
    expect(r.step).toBe(5);
    expect(r.steps).toEqual([true, true, true, true]);
    expect(r.banking).toMatchObject({
      o_bank_id: null,
      o_stripe_account_id: "acct_123",
    });
  });

  it("holds a stripe-only applicant on banking while routing is off", () => {
    const r = progress(reg(us_identity, contact, org, stripe), false);
    expect(r.step).toBe(4);
    expect(r.steps).toEqual([true, true, true, false]);
  });

  it("banking_with(false) refuses a stripe-only answer and keeps a bank", () => {
    const stripe_only = progress(reg(us_identity, contact, org, stripe));
    expect(stripe_only.banking_with(false)).toBeUndefined();
    expect(stripe_only.banking_with(true)).toMatchObject({
      o_stripe_account_id: "acct_123",
    });

    const banked = progress(reg(us_identity, contact, org, banking, stripe));
    expect(banked.banking_with(false)).toMatchObject({ o_bank_id: "999" });
  });

  it("a 501(c)(3) skips to banking without a bank or Stripe", () => {
    const r = progress(reg(us_identity, contact, org));
    expect(r.step).toBe(4);
    expect(r.banking).toBeUndefined();
  });

  it("needs the bank from a fiscally sponsored org, stripe or not", () => {
    const r = progress(reg(intl_identity, contact, org, fsa_docs, stripe));
    expect(r.step).toBe(4);
    expect(r.banking).toBeUndefined();
  });
});
