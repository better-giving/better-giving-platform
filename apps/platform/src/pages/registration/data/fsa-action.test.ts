import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import type { IFsaDocs, TStatus } from "@/reg/schema";
import { doc_args } from "$/__tests__/fixtures/route-args";
import { registrations } from "$/pg/schema/registration";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));

/** the deployed template config; tests move it between packets to prove
 * a new packet takes the current template */
const TPL_2024 = "tpl-2024";
const anvil_env = vi.hoisted(() => ({
  fsa_template_id: "" as string | undefined,
  fsa_2026_template_id: undefined as string | undefined,
}));
vi.mock("$/env", async (real) => ({
  ...(await real<typeof import("$/env")>()),
  anvil: anvil_env,
}));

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

// the packet is anvil's, minted in the registrant's name: minting one is the
// harm, so every test reads whether it was asked for.
vi.mock("#/.server/registration/gen-fsa-signing-url", () => ({
  gen_fsa_signing_url: vi.fn(async () => ({
    url: "https://anvil.test/sign",
    doc_eid: "doc-1",
  })),
}));

vi.mock("#/.server/registration/helpers", () => ({
  reg_id_from_signer_eid: vi.fn(),
}));

import { get_session } from "#/.server/auth";
import { gen_fsa_signing_url } from "#/.server/registration/gen-fsa-signing-url";
import { reg_id_from_signer_eid } from "#/.server/registration/helpers";
import { loader } from "#/routes/_app.register.$reg_id._steps.3/route";
import { enqueue } from "$/kit/queue";
import { reg_get } from "$/pg/queries/registration";
import { create_test_db } from "$/pg/test-utils/pglite";
import { action } from "./fsa-action";

const RID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const EMAIL = "jane@test.com";

/** org type answered — what `Progress.org_type` reads as ready to sign */
const READY = {
  r_first_name: "Jane",
  r_last_name: "Doe",
  o_name: "Test Org",
  r_org_role: "ceo",
  rm: "search-engines",
  o_website: "https://example.org",
  o_hq_country: "Philippines",
  o_designation: "Charity",
  o_type: "other",
  o_registration_number: "before",
} as const;

/** the private R2 reference prefix; u-1 is the registrant */
const STORE = "r2://private";

const DOCS: IFsaDocs = {
  o_registration_number: "after",
  o_legal_entity_type: "Nonprofit Corporation",
  o_project_description: "Providing humanitarian aid globally",
  o_proof_of_reg: `${STORE}/docs/u-1/registration-abc.pdf`,
  r_proof_of_identity: `${STORE}/docs/u-1/passport-abc.pdf`,
};

/** the 2026 agreement fills attachment a field by field, so a packet cast
 * from the 2026 template needs these answers on the merged row */
const ATTACHMENT = {
  o_project_name: "Clean Wells",
  o_project_purpose: "Safe water for rural schools",
  o_project_activities: "Drilling and upkeep",
  o_project_locations: "Kenya",
  o_results_publication: "Yearly report on our website",
} as const;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  await test_db.current!.db.delete(registrations);
  vi.mocked(enqueue).mockClear();
  vi.mocked(gen_fsa_signing_url).mockClear();
  vi.mocked(reg_id_from_signer_eid).mockReset();
  anvil_env.fsa_template_id = TPL_2024;
  anvil_env.fsa_2026_template_id = undefined;
  vi.mocked(get_session).mockResolvedValue({
    user: { id: "u-1", email: EMAIL, role: null } as any,
  });
});

const SEEN_AT = "2026-09-01T00:00:00.000Z";

const seed = (
  status: TStatus | null,
  fields: Partial<typeof registrations.$inferInsert> = READY
) =>
  test_db.current!.db.insert(registrations).values({
    id: RID,
    r_id: EMAIL,
    status,
    updated_at: SEEN_AT,
    ...fields,
  });

/** a thrown `Response` is the refusal; anything else is the action's answer */
const post_docs = (docs: IFsaDocs = DOCS) =>
  Promise.resolve(
    action({
      ...doc_args(
        new Request(`http://localhost/register/${RID}/3/fsa`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(docs),
        })
      ),
      params: { reg_id: RID },
      context: {} as any,
    } as any)
  ).then(
    (res) => res as Response,
    (thrown: unknown) => {
      if (thrown instanceof Response) return thrown;
      throw thrown;
    }
  );

const corporation = {
  ...READY,
  o_type: "us-npo-no-irs-letter",
  o_hq_country: "United States",
  o_ein: "123456789",
  o_incorporation_state: "Texas",
  o_articles_of_incorporation: `${STORE}/docs/u-1/articles.pdf`,
  o_good_standing_cert: `${STORE}/docs/u-1/cert.pdf`,
  o_ein_letter: `${STORE}/docs/u-1/ein.pdf`,
} as const;
const project = {
  ...READY,
  o_type: "us-model-c",
  o_hq_country: "United States",
  o_registration_number: null,
  o_responsible_individuals: [
    {
      name: "Jane Doe",
      role: "Director",
      email: EMAIL,
      id_doc: `${STORE}/docs/u-1/passport.pdf`,
    },
  ],
  o_budget_amount: 2000,
  o_budget_costs: "Drilling",
  o_payout_holder_type: "grantee",
  o_w9_doc_eid: "w9",
} satisfies Partial<typeof registrations.$inferInsert>;

const corporation_docs = {
  ...ATTACHMENT,
  o_legal_entity_type: "Nonprofit corporation",
  o_legal_name: "Test Org",
  o_jurisdiction: "Texas",
  o_project_budget_summary: "$2000",
  o_project_individuals: "Jane Doe",
};
const project_docs = {
  ...ATTACHMENT,
  o_legal_entity_type: "Individual",
  o_legal_name: "Jane Doe",
  o_jurisdiction: "Texas",
};

const released = { fsa_review_requested_at: SEEN_AT, fsa_released_at: SEEN_AT };

test.each([
  ["corporation", corporation, corporation_docs],
  ["project", { ...project, o_w9_doc_eid: null }, project_docs],
] as const)(
  "holds %s before signing and keeps retries on the same review",
  async (_, identity, docs) => {
    await seed("01", identity);
    const res = await post_docs(docs);
    expect(gen_fsa_signing_url).not.toHaveBeenCalled();
    expect(res.headers.get("location")).toBe(`/register/${RID}/3`);
    const held = await reg_get(RID);
    expect(held).toMatchObject({
      ...docs,
      fsa_review_requested_at: expect.any(String),
      fsa_released_at: null,
      o_fsa_signing_url: null,
      o_fsa_doc_eid: null,
    });
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "reg-updated",
        payload: expect.objectContaining({
          id: RID,
          fsa_review_requested_at: held!.fsa_review_requested_at,
        }),
      })
    );
    await post_docs(docs);
    expect(await reg_get(RID)).toEqual(held);
    expect(gen_fsa_signing_url).not.toHaveBeenCalled();
  }
);

test("an international applicant keeps the signed agreement while signing a new one", async () => {
  await seed("01", {
    ...READY,
    ...DOCS,
    o_fsa_doc_eid: "doc-old",
    o_fsa_signing_url: "https://anvil.test/open",
    o_fsa_signed_doc_url: "https://anvil.test/signed",
  });
  await post_docs();
  expect(gen_fsa_signing_url).toHaveBeenCalledOnce();
  expect(await reg_get(RID)).toHaveProperty(
    "o_fsa_signed_doc_url",
    "https://anvil.test/signed"
  );
});

test("a U.S. draft marked international needs a choice before documents or signing", async () => {
  await seed("01", { ...READY, o_hq_country: "United States" });
  const url = new URL(`http://localhost/register/${RID}/3`);
  const page = await loader({
    ...doc_args(new Request(url)),
    params: { reg_id: RID },
    context: {} as any,
  } as any);
  expect(page).toBeInstanceOf(Response);
  expect((page as Response).headers.get("location")).toBe("../identity");
  expect((await post_docs()).headers.get("location")).toBe(
    `/register/${RID}/identity`
  );
  expect(gen_fsa_signing_url).not.toHaveBeenCalled();
  expect((await reg_get(RID))?.o_type).toBe("other");
});

test("a retry after enqueue fails delivers the saved request under the same key", async () => {
  await seed("01", project);
  vi.mocked(enqueue).mockRejectedValueOnce(new Error("queue unavailable"));
  await expect(post_docs(project_docs)).rejects.toThrow("queue unavailable");
  const held = await reg_get(RID);
  await post_docs(project_docs);
  expect(await reg_get(RID)).toEqual(held);
  expect(enqueue).toHaveBeenCalledTimes(2);
  expect(vi.mocked(enqueue).mock.calls[1][0].dedupe).toEqual(
    vi.mocked(enqueue).mock.calls[0][0].dedupe
  );
  expect(gen_fsa_signing_url).not.toHaveBeenCalled();
});

test.each([
  ["legal name", { o_legal_name: "River Services Inc." }, null],
  ["project purpose", { o_project_purpose: "Changed purpose" }, "w9"],
])(
  "resubmitting a changed %s keeps the signed W-9 only while it names the same payee",
  async (_, edit, w9) => {
    await seed("01", { ...project, ...project_docs, ...released });
    await post_docs({ ...project_docs, ...edit });
    expect(await reg_get(RID)).toMatchObject({ ...edit, o_w9_doc_eid: w9 });
  }
);

test("a project can correct its answers after release and before signing its W-9", async () => {
  await seed("01", {
    ...project,
    ...project_docs,
    ...released,
    o_w9_doc_eid: null,
  });
  const edited = { ...project_docs, o_project_purpose: "Changed purpose" };
  expect((await post_docs(edited)).headers.get("location")).toBe(
    `/register/${RID}/3`
  );
  expect(await reg_get(RID)).toMatchObject({
    ...edited,
    fsa_released_at: null,
  });
  expect(gen_fsa_signing_url).not.toHaveBeenCalled();
});

test("an admin posting new answers replaces the released packet with a review request, retaining the alert", async () => {
  await seed("01", {
    ...project,
    ...project_docs,
    ...released,
    fsa_alerted_at: SEEN_AT,
    o_w9_weld_eid: "pending",
    o_fsa_doc_eid: "doc-old",
    o_fsa_signing_url: "https://anvil.test/open",
    o_fsa_signed_doc_url: "https://anvil.test/signed",
    o_fsa_template_eid: TPL_2024,
  });
  vi.mocked(get_session).mockResolvedValue({
    user: { id: "u-2", email: "admin@example.com", role: "admin" } as any,
  });
  const edited = { ...project_docs, o_project_purpose: "Changed purpose" };
  expect((await post_docs(edited)).headers.get("location")).toBe(
    `/register/${RID}/3`
  );
  expect(await reg_get(RID)).toMatchObject({
    ...edited,
    o_w9_weld_eid: null,
    fsa_released_at: null,
    fsa_review_requested_at: expect.any(String),
    fsa_alerted_at: SEEN_AT,
    o_fsa_doc_eid: null,
    o_fsa_signing_url: null,
    o_fsa_signed_doc_url: null,
    o_fsa_template_eid: null,
  });
  await post_docs(edited);
  expect(gen_fsa_signing_url).not.toHaveBeenCalled();
  expect(enqueue).toHaveBeenCalledOnce();
});

describe("fsa action — documentation form", () => {
  test("returns the signer to the sign-result page when posted by a client navigation", async () => {
    await seed("01");
    // a client submission arrives raw: `.data` suffix and `_routes` left in
    const raw = new Request(
      `http://localhost/register/${RID}/3/fsa.data?_routes=routes%2Ffsa`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(DOCS),
      }
    );
    await action({
      request: raw,
      url: new URL(`http://localhost/register/${RID}/3/fsa`),
      params: { reg_id: RID },
      context: {} as any,
    } as any);

    expect(vi.mocked(gen_fsa_signing_url).mock.calls[0][2]).toBe(
      `http://localhost/register/${RID}/sign-result`
    );
  });

  test("refuses another user's application with 403 and writes nothing", async () => {
    await seed("01");
    vi.mocked(get_session).mockResolvedValue({
      user: { id: "u-2", email: "mallory@test.com", role: null } as any,
    });

    const res = await post_docs();

    expect(res.status).toBe(403);
    expect(gen_fsa_signing_url).not.toHaveBeenCalled();
    const row = await reg_get(RID);
    expect(row?.o_registration_number).toBe("before");
    expect(row?.o_fsa_signing_url).toBeNull();
    expect(enqueue).not.toHaveBeenCalled();
  });

  // a step 3 tab left open past submit or approval: the draft status the
  // packet writes would pull the row out of review.
  test("an admin mints the packet in the registrant's name", async () => {
    // over the documents the registrant saved: an admin's own uploads would
    // land in the admin's folder
    await seed("01", {
      ...READY,
      o_proof_of_reg: DOCS.o_proof_of_reg,
      r_proof_of_identity: DOCS.r_proof_of_identity,
    });
    vi.mocked(get_session).mockResolvedValue({
      user: { id: "u-9", email: "ops@test.com", role: "admin" } as any,
    });

    const res = await post_docs();

    expect(res.headers.get("location")).toBe("https://anvil.test/sign");
    expect(vi.mocked(gen_fsa_signing_url).mock.calls[0][1]).toMatchObject({
      email: EMAIL,
      first_name: "Jane",
      role: "CEO",
      agreement: {
        registration_number: "after",
        entity_type: "Nonprofit Corporation",
        project_description: "Providing humanitarian aid globally",
      },
    });
    expect(await reg_get(RID)).toMatchObject({
      o_registration_number: "after",
      o_fsa_signing_url: "https://anvil.test/sign",
    });
  });

  test("refuses another user's upload with 400 and mints nothing", async () => {
    await seed("01");

    const res = await post_docs({
      ...DOCS,
      r_proof_of_identity: `${STORE}/docs/u-2/passport-xyz.pdf`,
    });

    expect(res.status).toBe(400);
    expect(gen_fsa_signing_url).not.toHaveBeenCalled();
    expect((await reg_get(RID))?.r_proof_of_identity).toBeNull();
  });

  test("takes the urls already on the row, from before documents went private", async () => {
    const legacy = {
      o_proof_of_reg: "https://example.com/registration.pdf",
      r_proof_of_identity: "https://example.com/passport.pdf",
    };
    await seed("01", { ...READY, ...legacy });

    const res = await post_docs({ ...DOCS, ...legacy });

    expect(res.headers.get("location")).toBe("https://anvil.test/sign");
  });

  test.each<[TStatus, string]>([
    ["02", `/register/${RID}/5`],
    ["03", "/register/success"],
  ])("sends a %s application to %s with no packet", async (status, path) => {
    await seed(status);

    const res = await post_docs();

    expect(res.status).toBe(302);
    expect(
      new URL(res.headers.get("location")!, "http://localhost").pathname
    ).toBe(path);
    expect(gen_fsa_signing_url).not.toHaveBeenCalled();
    const row = await reg_get(RID);
    expect(row?.status).toBe(status);
    expect(row?.o_registration_number).toBe("before");
    expect(enqueue).not.toHaveBeenCalled();
  });

  test("a 501(c)(3) missing its EIN cannot sign an international agreement", async () => {
    await seed("01", {
      ...READY,
      o_hq_country: "United States",
      o_type: "501c3",
      o_ein: null,
    });
    const before = await reg_get(RID);
    expect((await post_docs()).status).toBe(400);
    expect(gen_fsa_signing_url).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
    expect(await reg_get(RID)).toEqual(before);
  });

  // nothing may move a rejected row to draft but a recorded packet: step 5
  // would offer Submit over a reason the applicant never addressed.
  test("a request refused before anvil leaves a rejected row as it was", async () => {
    const { o_type: _, ...untyped } = READY;
    await seed("04", untyped);

    const res = await post_docs();

    expect(res.status).toBe(400);
    expect(gen_fsa_signing_url).not.toHaveBeenCalled();
    expect(await reg_get(RID)).toMatchObject({
      status: "04",
      updated_at: SEEN_AT,
    });
  });

  test("an anvil failure leaves a rejected row as it was", async () => {
    await seed("04");
    vi.mocked(gen_fsa_signing_url).mockRejectedValueOnce(new Error("anvil"));

    await expect(post_docs()).rejects.toThrow("anvil");

    expect(await reg_get(RID)).toMatchObject({
      status: "04",
      updated_at: SEEN_AT,
      o_registration_number: "before",
    });
    expect(enqueue).not.toHaveBeenCalled();
  });

  // a second tab submits while anvil is minting: the packet write is the
  // compare-and-set that catches it.
  test("drops a packet for a row submitted while it was minted", async () => {
    await seed("01");
    vi.mocked(gen_fsa_signing_url).mockImplementationOnce(async () => {
      await test_db
        .current!.db.update(registrations)
        .set({ status: "02", updated_at: new Date().toISOString() });
      return { url: "https://anvil.test/sign", doc_eid: "doc-1" };
    });

    const res = await post_docs();

    expect(res.headers.get("location")).toBe(`/register/${RID}/5`);
    expect(await reg_get(RID)).toMatchObject({
      status: "02",
      o_fsa_signing_url: null,
      o_registration_number: "before",
    });
    expect(enqueue).not.toHaveBeenCalled();
  });

  test.each<TStatus>(["01", "04"])(
    "records the documents and the packet on a %s application",
    async (status) => {
      await seed(status);

      const res = await post_docs();

      expect(res.headers.get("location")).toBe("https://anvil.test/sign");
      const row = await reg_get(RID);
      expect(row).toMatchObject({
        status: "01",
        o_registration_number: "after",
        o_fsa_signing_url: "https://anvil.test/sign",
        o_fsa_doc_eid: "doc-1",
      });
      expect(enqueue).toHaveBeenCalledOnce();
    }
  );

  test("international signers keep the current agreement with the U.S. template configured", async () => {
    await seed("01");
    anvil_env.fsa_2026_template_id = "tpl-2026";
    expect((await post_docs()).headers.get("location")).toBe(
      "https://anvil.test/sign"
    );
    expect(vi.mocked(gen_fsa_signing_url).mock.calls[0][3]).toBe(TPL_2024);
    expect((await reg_get(RID))?.o_fsa_template_eid).toBe(TPL_2024);
  });

  test("a new signature takes the 2026 template over a 2024 packet", async () => {
    await seed("01", {
      ...project,
      ...project_docs,
      ...released,
      o_fsa_template_eid: TPL_2024,
      o_fsa_signing_url: "https://anvil.test/first",
      o_fsa_doc_eid: "doc-0",
      o_fsa_signed_doc_url: "https://anvil.test/download/doc-0",
    });
    anvil_env.fsa_2026_template_id = "tpl-2026";

    await post_docs(project_docs);

    expect(vi.mocked(gen_fsa_signing_url).mock.calls[0][3]).toBe("tpl-2026");
    expect(await reg_get(RID)).toMatchObject({
      o_fsa_template_eid: "tpl-2026",
      o_fsa_doc_eid: "doc-1",
      o_fsa_signed_doc_url: null,
    });
  });

  // the 2026 agreement fills attachment a field by field: a
  // project-description-only row has nothing to fill it with
  test("refuses a 2026 packet when attachment a is unanswered", async () => {
    await seed("01", { ...project, ...released });
    anvil_env.fsa_2026_template_id = "tpl-2026";

    const res = await post_docs({
      ...project_docs,
      o_project_purpose: undefined,
    });

    expect(res.status).toBe(400);
    expect(gen_fsa_signing_url).not.toHaveBeenCalled();
    expect(await reg_get(RID)).toMatchObject({
      o_project_name: null,
      o_fsa_template_eid: null,
    });
    expect(enqueue).not.toHaveBeenCalled();
  });
});

describe("fsa action — sign-result retry", () => {
  const post_eid = () =>
    Promise.resolve(
      action({
        ...doc_args(
          new Request(`http://localhost/register/${RID}/sign-result`, {
            method: "POST",
            body: new URLSearchParams({ signer_eid: "signer-1" }),
          })
        ),
        params: { reg_id: RID },
        context: {} as any,
      } as any)
    ).then(
      (res) => res as Response,
      (thrown: unknown) => {
        if (thrown instanceof Response) return thrown;
        throw thrown;
      }
    );

  test.each([
    ["corporation", corporation, corporation_docs],
    ["project", project, project_docs],
  ] as const)(
    "no default template for a released U.S. %s, including retries",
    async (_, identity, docs) => {
      await seed("01", {
        ...identity,
        ...docs,
        ...released,
        o_fsa_signing_url: "https://anvil.test/old",
        o_fsa_template_eid: TPL_2024,
      });
      vi.mocked(reg_id_from_signer_eid).mockResolvedValue(RID);
      for (const missing of [undefined, TPL_2024]) {
        anvil_env.fsa_2026_template_id = missing;
        expect((await post_docs(docs)).status).toBe(409);
        expect((await post_eid()).status).toBe(409);
        const url = new URL(`http://localhost/register/${RID}/3`);
        const reg = await loader({
          ...doc_args(new Request(url)),
          params: { reg_id: RID },
          context: {},
        } as any);
        expect(reg).toMatchObject({
          fsa_released_at: null,
          o_fsa_signing_url: undefined,
        });
      }
      expect(gen_fsa_signing_url).not.toHaveBeenCalled();
    }
  );

  test("even after release a project needs its W-9 to open or retry signing", async () => {
    await seed("01", {
      ...project,
      ...project_docs,
      ...released,
      o_w9_doc_eid: null,
    });
    anvil_env.fsa_2026_template_id = "tpl-2026";
    expect((await post_docs(project_docs)).status).toBe(400);
    expect((await post_eid()).headers.get("location")).toBe(
      `/register/${RID}/3`
    );
    expect(gen_fsa_signing_url).not.toHaveBeenCalled();
    expect(reg_id_from_signer_eid).not.toHaveBeenCalled();
  });

  test("a held application returns to the agreement step without contacting Anvil", async () => {
    await seed("01", {
      ...project,
      ...project_docs,
      fsa_review_requested_at: SEEN_AT,
      o_fsa_doc_eid: "doc-0",
    });
    vi.mocked(reg_id_from_signer_eid).mockResolvedValue(RID);
    const res = await post_eid();
    expect(res.headers.get("location")).toBe(`/register/${RID}/3`);
    expect(reg_id_from_signer_eid).not.toHaveBeenCalled();
    expect(gen_fsa_signing_url).not.toHaveBeenCalled();
  });

  test("a signer on a different application cannot be retried", async () => {
    await seed("01", { ...READY, ...DOCS });
    vi.mocked(reg_id_from_signer_eid).mockResolvedValue("other-registration");
    expect((await post_eid()).status).toBe(403);
    expect(gen_fsa_signing_url).not.toHaveBeenCalled();
  });

  test("refuses another user's signer with 403 and mints nothing", async () => {
    await seed("01");
    vi.mocked(reg_id_from_signer_eid).mockResolvedValue(RID);
    vi.mocked(get_session).mockResolvedValue({
      user: { id: "u-2", email: "mallory@test.com", role: null } as any,
    });

    const res = await post_eid();

    expect(res.status).toBe(403);
    expect(gen_fsa_signing_url).not.toHaveBeenCalled();
  });

  // a packet expired unsigned: reissued from the documents already on the
  // row, which the retry has no copy of and so must leave as they are.
  test("reissues the owner's packet over the documents on the row", async () => {
    await seed("01", {
      ...READY,
      ...DOCS,
      o_fsa_signing_url: "https://anvil.test/expired",
      o_fsa_doc_eid: "doc-0",
    });
    vi.mocked(reg_id_from_signer_eid).mockResolvedValue(RID);

    anvil_env.fsa_2026_template_id = "tpl-2026";
    const res = await post_eid();

    expect(res.headers.get("location")).toBe("https://anvil.test/sign");
    expect(vi.mocked(gen_fsa_signing_url).mock.calls[0][3]).toBe(TPL_2024);
    expect(vi.mocked(gen_fsa_signing_url).mock.calls[0][1]).toMatchObject({
      email: EMAIL,
      agreement: { registration_number: "after" },
    });
    expect(await reg_get(RID)).toMatchObject({
      status: "01",
      ...DOCS,
      o_fsa_signing_url: "https://anvil.test/sign",
      o_fsa_doc_eid: "doc-1",
    });
    expect(enqueue).toHaveBeenCalledOnce();
  });

  test("reissues a 2024 packet from the 2026 template", async () => {
    await seed("01", {
      ...corporation,
      ...corporation_docs,
      ...released,
      o_fsa_doc_eid: "doc-0",
      o_fsa_template_eid: TPL_2024,
    });
    vi.mocked(reg_id_from_signer_eid).mockResolvedValue(RID);
    anvil_env.fsa_2026_template_id = "tpl-2026";

    await post_eid();

    expect(vi.mocked(gen_fsa_signing_url).mock.calls[0][3]).toBe("tpl-2026");
    expect((await reg_get(RID))?.o_fsa_template_eid).toBe("tpl-2026");
  });

  test("sends a retry with attachment a unanswered to the agreement step", async () => {
    await seed("01", {
      ...project,
      ...released,
      o_fsa_doc_eid: "doc-0",
    });
    vi.mocked(reg_id_from_signer_eid).mockResolvedValue(RID);
    anvil_env.fsa_2026_template_id = "tpl-2026";

    const res = await post_eid();

    expect(res.headers.get("location")).toBe(`/register/${RID}/3`);
    expect(gen_fsa_signing_url).not.toHaveBeenCalled();
    expect((await reg_get(RID))?.o_fsa_doc_eid).toBe("doc-0");
  });
});

describe("agreement step — an unsigned packet", () => {
  // the form reopens a signing link the loader hands it when no answer changed
  test.each([
    [
      "a released U.S. application",
      { ...project, ...project_docs, ...released },
      "tpl-2026",
      "https://anvil.test/open",
    ],
    [
      "a superseded U.S. template",
      { ...project, ...project_docs, ...released },
      TPL_2024,
      undefined,
    ],
    [
      "a U.S. packet without a template",
      { ...project, ...project_docs, ...released },
      null,
      undefined,
    ],
    [
      "a held U.S. application",
      { ...project, ...project_docs, fsa_review_requested_at: SEEN_AT },
      "tpl-2026",
      undefined,
    ],
    [
      "an international application",
      { ...READY, ...DOCS },
      TPL_2024,
      "https://anvil.test/open",
    ],
    [
      "an international packet without a template",
      { ...READY, ...DOCS },
      null,
      "https://anvil.test/open",
    ],
  ] as const)(
    "hands the form its signing link only while it is usable: %s",
    async (_, fields, o_fsa_template_eid, resumed) => {
      await seed("01", {
        ...fields,
        o_fsa_signing_url: "https://anvil.test/open",
        o_fsa_doc_eid: "doc-0",
        o_fsa_template_eid,
      });
      anvil_env.fsa_2026_template_id = "tpl-2026";

      const url = new URL(`http://localhost/register/${RID}/3`);
      const reg = await loader({
        ...doc_args(new Request(url)),
        params: { reg_id: RID },
        context: {} as any,
      } as any);

      expect(reg).toMatchObject({ id: RID });
      expect((reg as any).o_fsa_signing_url).toBe(resumed);
    }
  );
});
