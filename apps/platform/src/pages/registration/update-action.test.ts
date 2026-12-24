import { eq } from "drizzle-orm";
import type { data } from "react-router";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import type { TStatus } from "@/reg/schema";
import { FOREIGN_DOC } from "$/doc-access";
import { npos } from "$/pg/schema/npo";
import { registrations } from "$/pg/schema/registration";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));

vi.mock("$/pg/db", () => ({
  db: new Proxy(
    {},
    {
      get(_, prop) {
        const real = test_db.current?.db;
        if (!real) throw new Error("test_db not initialized");
        return (real as any)[prop];
      },
    }
  ),
}));

vi.mock("$/kit/queue", () => ({ enqueue: vi.fn(async () => {}) }));

vi.mock("#/.server/auth", async () =>
  (await import("$/auth/test-utils")).make_auth_mock({ session: true })
);

import { get_session } from "#/.server/auth";
import { enqueue } from "$/kit/queue";
import { reg_get } from "$/pg/queries/registration";
import { create_test_db } from "$/pg/test-utils/pglite";
import { type IUpdateActionOpts, update_action } from "./update-action";

const RID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const EMAIL = "jane@test.com";
const SEEN_AT = "2026-09-01T00:00:00.000Z";
/** the private R2 reference prefix */
const STORE = "r2://private";
const OWN_DOC = `${STORE}/docs/u-1/statement-abc.pdf`;
const OTHERS_DOC = `${STORE}/docs/u-2/passport-xyz.pdf`;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  await test_db.current!.db.delete(registrations);
  await test_db.current!.db.delete(npos);
  vi.mocked(enqueue).mockClear();
  vi.mocked(get_session).mockResolvedValue({
    user: { id: "u-1", email: EMAIL, role: null } as any,
  });
});

const seed = (status: TStatus | null) =>
  test_db.current!.db.insert(registrations).values({
    id: RID,
    r_id: EMAIL,
    status,
    o_website: "https://before.org",
    updated_at: SEEN_AT,
  });

const save_org_step = () =>
  update_action("3")({
    request: new Request(`http://localhost/register/${RID}/2`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        update_type: "org",
        o_website: "https://after.org",
      }),
    }),
    params: { reg_id: RID },
    context: {} as any,
  } as any);

/** a thrown `Response` is the refusal; anything else is the action's answer */
const settle = (p: unknown) =>
  Promise.resolve(p).then(
    (res) => res as Response,
    (thrown: unknown) => {
      if (thrown instanceof Response) return thrown;
      throw thrown;
    }
  );

describe("update_action — step save", () => {
  // a step form left open in another tab still posts after the applicant
  // submitted, or after review approved them. it lands where the step loader
  // would have sent that tab, not on an error page.
  test.each<[TStatus, string]>([
    ["02", `/register/${RID}/5`],
    ["03", "/register/success"],
  ])(
    "sends a %s application to %s and writes nothing",
    async (status, path) => {
      await seed(status);

      const res = await settle(save_org_step());

      expect(res.status).toBe(302);
      expect(
        new URL(res.headers.get("location")!, "http://localhost").pathname
      ).toBe(path);
      const row = await reg_get(RID);
      expect(row?.status).toBe(status);
      expect(row?.o_website).toBe("https://before.org");
      expect(enqueue).not.toHaveBeenCalled();
    }
  );

  test("refuses another user's save with 401 and writes nothing", async () => {
    await seed("01");
    vi.mocked(get_session).mockResolvedValue({
      user: { id: "u-2", email: "mallory@test.com", role: null } as any,
    });

    const res = await settle(save_org_step());

    expect(res.status).toBe(401);
    expect(await reg_get(RID)).toMatchObject({
      o_website: "https://before.org",
      updated_at: SEEN_AT,
    });
    expect(enqueue).not.toHaveBeenCalled();
  });

  // a rejected application is reopened by editing it; a legacy row with no
  // status is a draft, as the review step reads it.
  test.each<TStatus>(["01", "04"])(
    "saves a %s application back to draft",
    async (status) => {
      await seed(status);

      const res = await settle(save_org_step());

      expect(res.status).toBe(302);
      const row = await reg_get(RID);
      expect(row?.status).toBe("01");
      expect(row?.o_website).toBe("https://after.org");
      expect(enqueue).toHaveBeenCalledOnce();
    }
  );

  test("an org save carrying a type keeps the stored one", async () => {
    await seed("01");
    await test_db
      .current!.db.update(registrations)
      .set({ o_type: "501c3", updated_at: SEEN_AT });

    const res = await settle(
      update_action("3")({
        request: new Request(`http://localhost/register/${RID}/2`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            update_type: "org",
            o_website: "https://after.org",
            o_type: "us-model-c",
          }),
        }),
        params: { reg_id: RID },
        context: {} as any,
      } as any)
    );

    expect(res.status).toBe(302);
    expect(await reg_get(RID)).toMatchObject({
      o_website: "https://after.org",
      o_type: "501c3",
    });
  });
});

describe("update_action — where a save lands", () => {
  // every step before review is filled; `o_bank_id` decides whether
  // `Progress` reads the application as on step 4 or 5
  const seed_banking = (o_bank_id: string | null) =>
    test_db.current!.db.insert(registrations).values({
      id: RID,
      r_id: EMAIL,
      status: "01",
      r_first_name: "Jane",
      r_last_name: "Doe",
      r_contact_number: "1234567890",
      o_name: "Test Org",
      r_org_role: "ceo",
      rm: "search-engines",
      o_website: "https://example.com",
      o_designation: "Charity",
      o_type: "501c3",
      o_ein: "123456789",
      o_hq_country: "United States",
      o_bank_id,
      o_bank_statement: o_bank_id && "https://example.com/old.pdf",
    });

  const save_bank = (next: string, opts?: IUpdateActionOpts) =>
    settle(
      update_action(
        next,
        opts
      )({
        request: new Request(`http://localhost/register/${RID}/4`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            update_type: "banking",
            o_bank_id: "999",
            o_bank_statement: OWN_DOC,
          }),
        }),
        params: { reg_id: RID },
        context: {} as any,
      } as any)
    );

  test("sends a save on a finished application to the summary", async () => {
    await seed_banking("111");

    const res = await save_bank("4");

    expect(res.headers.get("location")).toBe("../5");
    expect(res.headers.has("X-Remix-Replace")).toBe(false);
    expect((await reg_get(RID))?.o_bank_id).toBe("999");
  });

  // a fetcher's redirect pushes a history entry unless the response says
  // replace, and back onto the same step reads as a back press doing nothing
  test.each([
    ["a first save", null],
    ["a change of a saved bank", "111"],
  ])("`next_always` sends %s to `next` in place", async (_, o_bank_id) => {
    await seed_banking(o_bank_id);

    const res = await save_bank("4", { next_always: true });

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("../4");
    expect(res.headers.get("X-Remix-Replace")).toBe("true");
    expect((await reg_get(RID))?.o_bank_id).toBe("999");
  });
});

describe("update_action — fiscal sponsorship details", () => {
  const person = {
    name: "Jane Doe",
    email: EMAIL,
    role: "Chair",
    id_doc: OWN_DOC,
  };
  const project = {
    o_type: "us-model-c",
    o_legal_entity_type: "Unincorporated association",
    o_responsible_individuals: [person],
    o_budget_amount: 500,
    o_budget_costs: "Supplies",
    o_payout_holder_type: "person",
    o_payout_holder_name: person.name,
    o_w9_doc_eid: "w9",
  } satisfies Partial<typeof registrations.$inferInsert>;
  const corporation = {
    o_type: "us-npo-no-irs-letter",
    o_legal_entity_type: "Nonprofit corporation",
    o_ein: "123456789",
    o_incorporation_state: "Iowa",
    o_jurisdiction: "Iowa",
    o_articles_of_incorporation: OWN_DOC,
    o_good_standing_cert: OWN_DOC,
    o_ein_letter: OWN_DOC,
    o_project_budget_summary: "Supplies",
    o_project_individuals: "Jane Doe",
  } as const;

  const signed = (details: Partial<typeof registrations.$inferInsert>) =>
    test_db.current!.db.insert(registrations).values({
      id: RID,
      r_id: EMAIL,
      status: "01",
      r_first_name: "Jane",
      r_last_name: "Doe",
      r_org_role: "ceo",
      rm: "search-engines",
      o_name: "Test Org",
      o_hq_country: "United States",
      o_website: "https://test.org",
      o_designation: "Charity",
      o_legal_name: "Test Org",
      o_jurisdiction: "California",
      o_project_name: "Training",
      o_project_purpose: "Literacy",
      o_project_activities: "Tutoring",
      o_project_locations: "Schools",
      o_results_publication: "Blog",
      fsa_review_requested_at: SEEN_AT,
      fsa_released_at: SEEN_AT,
      fsa_alerted_at: SEEN_AT,
      o_fsa_template_eid: "first-template",
      o_fsa_signing_url: "https://anvil.test/sign",
      o_fsa_signed_doc_url: "https://anvil.test/download/doc",
      o_fsa_doc_eid: "doc",
      o_bank_id: "111",
      o_bank_statement: OWN_DOC,
      ...details,
    });
  const save = (fields: object) =>
    settle(
      update_action("3")({
        request: new Request(`http://localhost/register/${RID}/details`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ update_type: "fs-details", ...fields }),
        }),
        params: { reg_id: RID },
      } as any)
    );

  test.each([
    ["project", project, { o_budget_amount: 500 }],
    ["corporation", corporation, { o_incorporation_state: "Iowa" }],
  ] as const)(
    "keeps the signed agreement and returns to the summary for unchanged %s details",
    async (_, details, answers) => {
      await signed(details);

      const res = await save(answers);

      expect(res.headers.get("location")).toBe("../5");
      expect(await reg_get(RID)).toMatchObject({
        o_fsa_signing_url: "https://anvil.test/sign",
        o_fsa_signed_doc_url: "https://anvil.test/download/doc",
        o_fsa_doc_eid: "doc",
        o_fsa_template_eid: "first-template",
        fsa_released_at: SEEN_AT,
      });
    }
  );

  test.each([
    [
      "signer role",
      project,
      { update_type: "contact", r_org_role_other: "Trustee" },
    ],
    ["name", project, { update_type: "contact", r_first_name: "Jill" }],
    [
      "agreement",
      project,
      { update_type: "fsa-doc", o_project_purpose: "Arts" },
    ],
    [
      "identity document",
      project,
      {
        o_responsible_individuals: [
          { ...person, id_doc: `${STORE}/docs/u-1/photo.pdf` },
        ],
      },
    ],
    [
      "certificate",
      corporation,
      { o_good_standing_cert: `${STORE}/docs/u-1/new-cert.pdf` },
    ],
    ["budget", project, { o_budget_amount: 600 }],
  ] as const)(
    "changing %s before signing resets the release but preserves the alert",
    async (_, details, edit) => {
      await signed({
        ...details,
        o_w9_weld_eid: "pending",
        o_fsa_doc_eid: null,
        o_fsa_template_eid: null,
        o_fsa_signing_url: null,
        o_fsa_signed_doc_url: null,
      });
      expect((await save(edit)).status).toBe(302);
      expect(await reg_get(RID)).toMatchObject({
        o_w9_weld_eid: null,
        fsa_review_requested_at: null,
        fsa_released_at: null,
        fsa_alerted_at: SEEN_AT,
      });
    }
  );

  test("the org step cannot move a project to another country", async () => {
    await signed(project);
    expect(
      (await save({ update_type: "org", o_hq_country: "Canada" })).status
    ).toBe(400);
    expect((await reg_get(RID))?.o_hq_country).toBe("United States");
  });

  test.each([
    ["the account holder", { o_payout_holder_type: "grantee" }, null],
    ["the budget", { o_budget_amount: 600 }, "w9"],
    [
      "the entity type",
      { update_type: "fsa-doc", o_legal_entity_type: "Individual" },
      null,
    ],
    [
      "the tax number",
      { update_type: "fsa-doc", o_registration_number: "987654321" },
      null,
    ],
    [
      "the project's purpose",
      { update_type: "fsa-doc", o_project_purpose: "Arts" },
      "w9",
    ],
    [
      "the paid person",
      {
        o_responsible_individuals: [
          person,
          { ...person, name: "Sam Lee", email: "sam@test.com" },
        ],
        o_payout_holder_name: "Sam Lee",
      },
      null,
    ],
    [
      "the legal name while a person is paid",
      { update_type: "fsa-doc", o_legal_name: "Renamed Org" },
      "w9",
    ],
  ] as const)(
    "changing %s keeps the signed W-9 only while it names the same payee",
    async (_, edit, w9) => {
      await signed(project);
      expect((await save(edit)).status).toBe(302);
      expect(await reg_get(RID)).toHaveProperty("o_w9_doc_eid", w9);
    }
  );

  test.each([
    ["a new signer name clears", { r_first_name: "Jill" }, null],
    [
      "a role described in other words keeps",
      { r_org_role_other: "Trustee" },
      "https://anvil.test/download/doc",
    ],
  ])(
    "international: %s the signed agreement, and the save goes to the summary",
    async (_, edit, signed_doc) => {
      await signed({
        o_type: "other",
        o_hq_country: "Kenya",
        o_registration_number: "KE-1",
        o_legal_entity_type: "Trust",
        o_project_description: "Clean water",
        o_proof_of_reg: OWN_DOC,
        r_proof_of_identity: OWN_DOC,
        r_org_role: "other",
        r_org_role_other: "Lead trustee",
        fsa_review_requested_at: null,
        fsa_released_at: null,
        fsa_alerted_at: null,
      });

      const res = await save({ update_type: "contact", ...edit });

      expect(res.headers.get("location")).toBe("../5");
      expect(await reg_get(RID)).toMatchObject({
        ...edit,
        o_fsa_signed_doc_url: signed_doc,
      });
    }
  );

  test("a new payee clears the signed W-9 when there is no release left to reset", async () => {
    await signed({
      ...project,
      fsa_review_requested_at: null,
      fsa_released_at: null,
      o_fsa_template_eid: null,
      o_fsa_signing_url: null,
      o_fsa_signed_doc_url: null,
      o_fsa_doc_eid: null,
    });
    expect((await save({ o_payout_holder_type: "grantee" })).status).toBe(302);
    expect(await reg_get(RID)).toHaveProperty("o_w9_doc_eid", null);
  });

  test("an agreement edit through a step save also revokes the signed packet", async () => {
    await signed(project);
    const res = await save({
      update_type: "fsa-doc",
      o_project_purpose: "Arts",
    });
    expect(res.headers.get("location")).toBe("../3");
    expect(await reg_get(RID)).toMatchObject({
      o_project_purpose: "Arts",
      o_fsa_signing_url: null,
      o_fsa_signed_doc_url: null,
      o_fsa_doc_eid: null,
      o_fsa_template_eid: null,
    });
  });

  test.each([
    ["a project name for a person", { o_payout_holder_name: "Test Org" }],
    [
      "a holder outside the project",
      { o_payout_holder_name: "Another Person" },
    ],
    [
      "removing the selected holder",
      { o_responsible_individuals: [{ ...person, name: "June Doe" }] },
    ],
  ] as const)("rejects %s in a partial project save", async (_, edit) => {
    await signed(project);
    expect((await save(edit)).status).toBe(400);
    expect(await reg_get(RID)).toMatchObject({
      ...project,
      o_fsa_doc_eid: "doc",
    });
  });

  test("moves the account from a person to the grantee's legal name", async () => {
    await signed(project);
    const grantee = {
      o_payout_holder_type: "grantee",
      o_payout_holder_name: null,
    };
    expect((await save(grantee)).status).toBe(302);
    expect(await reg_get(RID)).toMatchObject(grantee);
  });

  test("accepts an unanswered draft but refuses an incomplete holder choice", async () => {
    await test_db.current!.db.insert(registrations).values({
      id: RID,
      r_id: EMAIL,
      status: "01",
      o_type: "us-model-c",
      o_name: "Test Org",
    });
    expect((await save({ o_budget_amount: 500 })).status).toBe(302);
    expect((await save({ o_payout_holder_type: "person" })).status).toBe(400);
    expect((await save({ o_payout_holder_name: "Test Org" })).status).toBe(400);
    expect(await reg_get(RID)).toMatchObject({
      o_budget_amount: 500,
      o_payout_holder_type: null,
      o_payout_holder_name: null,
    });
  });

  test.each([
    [
      "articles of incorporation",
      corporation,
      { o_articles_of_incorporation: OTHERS_DOC },
    ],
    [
      "a good standing certificate",
      corporation,
      { o_good_standing_cert: OTHERS_DOC },
    ],
    ["an EIN letter", corporation, { o_ein_letter: OTHERS_DOC }],
    [
      "a budget document",
      project,
      // the summary is cleared so that the file alone is a valid budget
      {
        o_budget_doc: OTHERS_DOC,
        o_budget_amount: null,
        o_budget_costs: null,
      },
    ],
    [
      "a responsible individual's ID",
      project,
      { o_responsible_individuals: [{ ...person, id_doc: OTHERS_DOC }] },
    ],
  ] as const)(
    "refuses %s from another user's uploads, writing nothing",
    async (_, details, edit) => {
      await signed(details);
      const before = await reg_get(RID);

      const res = await save(edit);

      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ message: FOREIGN_DOC });
      expect(await reg_get(RID)).toEqual(before);
    }
  );

  test("an uploaded budget cannot coexist with a saved spending summary", async () => {
    await signed(project);
    const res = await save({ o_budget_doc: OWN_DOC });
    expect(res.status).toBe(400);
    expect(await reg_get(RID)).toMatchObject({
      ...project,
      o_budget_doc: null,
      o_fsa_doc_eid: "doc",
    });
  });

  test.each([
    [
      "project",
      project,
      { o_budget_amount: 700, o_incorporation_state: "Maine" },
    ],
    ["corporation", corporation, { o_budget_doc: OWN_DOC }],
    ["501c3", { o_type: "501c3" }, { o_budget_amount: 400 }],
    ["international", { o_type: "other" }, { o_incorporation_state: "Maine" }],
  ] as const)(
    "rejects fields from another path on %s",
    async (_, details, edit) => {
      await signed(details);
      expect((await save(edit)).status).toBe(400);
      expect(await reg_get(RID)).toMatchObject({
        ...details,
        o_fsa_doc_eid: "doc",
      });
      expect(enqueue).not.toHaveBeenCalled();
    }
  );

  test.each([
    ["budget", project, { o_budget_amount: 700 }],
    [
      "budget upload",
      project,
      { o_budget_doc: OWN_DOC, o_budget_amount: null, o_budget_costs: null },
    ],
    [
      "people",
      project,
      { o_responsible_individuals: [{ ...person, role: "Treasurer" }] },
    ],
    ["incorporation state", corporation, { o_incorporation_state: "Maine" }],
  ] as const)(
    "a change to %s clears the signed agreement and returns to the agreement step",
    async (_, details, edit) => {
      await signed(details);
      const res = await save(edit);
      expect(res.headers.get("location")).toBe("../3");
      expect(await reg_get(RID)).toMatchObject({
        ...edit,
        ...(details === corporation && { o_jurisdiction: "Maine" }),
        o_fsa_signing_url: null,
        o_fsa_signed_doc_url: null,
        o_fsa_doc_eid: null,
        o_fsa_template_eid: null,
      });
    }
  );
});

describe("update_action — document urls", () => {
  const seed_docs = () =>
    test_db.current!.db.insert(registrations).values({
      id: RID,
      r_id: EMAIL,
      status: "01",
      o_bank_id: "111",
      o_bank_statement: "https://example.com/old.pdf",
      r_proof_of_identity: "https://example.com/id.pdf",
    });

  const save = (body: object) =>
    settle(
      update_action("4")({
        request: new Request(`http://localhost/register/${RID}/4`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        params: { reg_id: RID },
        context: {} as any,
      } as any)
    );

  test.each([
    [
      "the bank statement",
      {
        update_type: "banking",
        o_bank_id: "999",
        o_bank_statement: OTHERS_DOC,
      },
    ],
    [
      "a proof of identity",
      { update_type: "fsa-doc", r_proof_of_identity: OTHERS_DOC },
    ],
  ])(
    "refuses %s from another user's uploads, writing nothing",
    async (_, body) => {
      await seed_docs();

      const res = await save(body);

      expect(res.status).toBe(400);
      const row = await reg_get(RID);
      expect(row?.o_bank_id).toBe("111");
      expect(row?.o_bank_statement).toBe("https://example.com/old.pdf");
      expect(row?.r_proof_of_identity).toBe("https://example.com/id.pdf");
    }
  );

  test("keeps a stored url posted back unchanged, from before documents went private", async () => {
    await seed_docs();

    const res = await save({
      update_type: "banking",
      o_bank_id: "999",
      o_bank_statement: "https://example.com/old.pdf",
    });

    expect(res.status).toBe(302);
    expect((await reg_get(RID))?.o_bank_id).toBe("999");
  });

  test("takes the writer's own upload", async () => {
    await seed_docs();

    const res = await save({
      update_type: "fsa-doc",
      r_proof_of_identity: OWN_DOC,
    });

    expect(res.status).toBe(302);
    expect((await reg_get(RID))?.r_proof_of_identity).toBe(OWN_DOC);
  });
});

describe("update_action — org slug", () => {
  const save_org = (fields: Record<string, unknown>) =>
    settle(
      update_action("3")({
        request: new Request(`http://localhost/register/${RID}/2`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ update_type: "org", ...fields }),
        }),
        params: { reg_id: RID },
        context: {} as any,
      } as any)
    );

  test("stores a valid slug trimmed", async () => {
    await seed("01");

    const res = await save_org({ o_slug: "  Harbor-Light " });

    expect(res.status).toBe(302);
    expect((await reg_get(RID))?.o_slug).toBe("Harbor-Light");
  });

  // pairs with the refusals below: the taken check reads the slug, not the table
  test("saves a slug when another nonprofit holds a different one", async () => {
    await seed("01");
    await test_db.current!.db.insert(npos).values({
      registration_number: "EIN-OTHER",
      name: "Other",
      endow_designation: "Charity",
      overview_pt: "[]",
      hq_country: "United States",
      slug: "other-slug",
    });

    const res = await save_org({ o_slug: "harbor-light" });

    expect(res.status).toBe(302);
    expect((await reg_get(RID))?.o_slug).toBe("harbor-light");
  });

  test("stores a cleared slug as null", async () => {
    await seed("01");
    await test_db
      .current!.db.update(registrations)
      .set({ o_slug: "harbor" })
      .where(eq(registrations.id, RID));

    const res = await save_org({ o_slug: "" });

    expect(res.status).toBe(302);
    expect((await reg_get(RID))?.o_slug).toBeNull();
  });

  // an older client's step form never sends the key
  test("saves a payload without the slug, leaving a stored one", async () => {
    await seed("01");
    await test_db
      .current!.db.update(registrations)
      .set({ o_slug: "harbor" })
      .where(eq(registrations.id, RID));

    const res = await save_org({ o_website: "https://after.org" });

    expect(res.status).toBe(302);
    expect(await reg_get(RID)).toMatchObject({
      o_website: "https://after.org",
      o_slug: "harbor",
    });
  });

  test.each([
    ["invalid", "harbor light", /Use only English letters/],
    ["reserved", "admin", /Pick a different slug: admin is reserved/],
  ])("refuses an %s slug and saves nothing", async (_, o_slug, message) => {
    await seed("01");

    const res = await save_org({ o_website: "https://after.org", o_slug });

    expect(res.status).toBe(400);
    expect((await res.json()).message).toMatch(message);
    expect(await reg_get(RID)).toMatchObject({
      o_website: "https://before.org",
      o_slug: null,
      updated_at: SEEN_AT,
    });
  });

  // a rejected application is editable like a draft, so it is refused alike
  test.each<TStatus>(["01", "04"])(
    "answers a slug a nonprofit holds in another case, on a %s application, as that field's error, saving nothing",
    async (status) => {
      await seed(status);
      await test_db.current!.db.insert(npos).values({
        registration_number: "EIN-OTHER",
        name: "Other",
        endow_designation: "Charity",
        overview_pt: "[]",
        hq_country: "United States",
        slug: "harbor-light",
      });

      const res = (await save_org({
        o_website: "https://after.org",
        o_slug: "Harbor-Light",
      })) as unknown as ReturnType<typeof data>;

      // action data, not a thrown refusal: the step reads it off fetcher.data
      expect(res.init?.status).toBe(400);
      expect(res.data).toEqual({
        field_errors: { o_slug: 'Slug "Harbor-Light" is already taken' },
      });
      expect(await reg_get(RID)).toMatchObject({
        status,
        o_website: "https://before.org",
        o_slug: null,
        updated_at: SEEN_AT,
      });
      expect(enqueue).not.toHaveBeenCalled();
    }
  );

  test("leaves a submitted application's slug as it was", async () => {
    await seed("02");

    const res = await save_org({ o_slug: "harbor" });

    expect(res.status).toBe(302);
    expect((await reg_get(RID))?.o_slug).toBeNull();
  });

  // a stale tab on a submitted application is sent where its loader would
  // send it, whatever slug it posts
  test.each(["02", "03"] as const)(
    "redirects a status %s application before answering a taken slug",
    async (status) => {
      await seed(status);
      await test_db.current!.db.insert(npos).values({
        registration_number: "EIN-OTHER",
        name: "Other",
        endow_designation: "Charity",
        overview_pt: "[]",
        hq_country: "United States",
        slug: "harbor-light",
      });

      const res = await save_org({ o_slug: "harbor-light" });

      expect(res.status).toBe(302);
      expect((await reg_get(RID))?.o_slug).toBeNull();
    }
  );

  test.each([
    [
      "spaced",
      "Kebenei Foundation Official",
      "enter a web address without spaces",
    ],
    ["dotless", "N/A", "invalid url"],
    ["http scheme", "http://kebenei.org", "invalid url"],
    ["blank", "   ", "required"],
  ])(
    "refuses a %s website and saves nothing",
    async (_, o_website, message) => {
      await seed("01");

      const res = await save_org({ o_website });

      expect(res.status).toBe(400);
      expect((await res.json()).message).toBe(message);
      expect(await reg_get(RID)).toMatchObject({
        o_website: "https://before.org",
        updated_at: SEEN_AT,
      });
      expect(enqueue).not.toHaveBeenCalled();
    }
  );
});
