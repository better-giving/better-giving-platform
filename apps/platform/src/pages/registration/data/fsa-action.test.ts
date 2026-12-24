import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import type { IFsaDocs } from "@/reg/schema";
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

vi.mock("#/.server/auth", async () =>
  (await import("$/auth/test-utils")).make_auth_mock({ session: true })
);

// a packet is minted in the registrant's name and each signature is paid for:
// minting one is the harm, so every test reads whether it was asked for.
vi.mock("#/.server/registration/gen-fsa-signing-url", () => ({
  gen_fsa_signing_url: vi.fn(async () => ({
    url: "https://anvil.test/sign",
    doc_eid: "doc-1",
  })),
}));

vi.mock("#/.server/registration/helpers", () => ({
  reg_id_from_signer_eid: vi.fn(),
}));

const W9_URL = "https://anvil.test/w9";
vi.mock("#/.server/registration/weld-data", () => ({
  weld_fn: vi.fn(async (slug: string) => ({ eid: slug })),
  weld_data_create: vi.fn(async () => ({
    eid: "w9-submission",
    continueURL: W9_URL,
  })),
  weld_data_fn: vi.fn(async () => ({
    isAllComplete: false,
    isExpired: false,
    continueURL: `${W9_URL}/started`,
    documentGroup: null,
  })),
}));

import { get_session } from "#/.server/auth";
import { gen_fsa_signing_url } from "#/.server/registration/gen-fsa-signing-url";
import { reg_id_from_signer_eid } from "#/.server/registration/helpers";
import {
  weld_data_create,
  weld_data_fn,
  weld_fn,
} from "#/.server/registration/weld-data";
import { loader } from "#/routes/_app.register.$reg_id.sign/api";
import { reg_get } from "$/pg/queries/registration";
import { create_test_db } from "$/pg/test-utils/pglite";
import { action } from "./fsa-action";

const RID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const EMAIL = "jane@test.com";

const SEEN_AT = "2026-09-01T00:00:00.000Z";
/** the private R2 reference prefix; u-1 is the registrant */
const STORE = "r2://private";

/** an international application in review, its agreement sent */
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
  o_registration_number: "ph-123",
  o_proof_of_reg: `${STORE}/docs/u-1/registration-abc.pdf`,
  r_proof_of_identity: `${STORE}/docs/u-1/passport-abc.pdf`,
  status: "02",
  fsa_released_at: SEEN_AT,
} satisfies Partial<typeof registrations.$inferInsert>;

const DOCS: IFsaDocs = {
  o_legal_entity_type: "Nonprofit Corporation",
  o_project_description: "Providing humanitarian aid globally",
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
  vi.clearAllMocks();
  vi.mocked(reg_id_from_signer_eid).mockResolvedValue(RID);
  anvil_env.fsa_template_id = TPL_2024;
  anvil_env.fsa_2026_template_id = "tpl-2026";
  vi.mocked(get_session).mockResolvedValue({
    user: { id: "u-1", email: EMAIL, role: null } as any,
  });
});

type Row = typeof registrations.$inferInsert;

const seed = (fields: Partial<Row> = READY) =>
  test_db.current!.db.insert(registrations).values({
    id: RID,
    r_id: EMAIL,
    updated_at: SEEN_AT,
    ...fields,
  });

const signed_in_as = (email: string, role: string | null = null) =>
  vi.mocked(get_session).mockResolvedValue({
    user: { id: "u-2", email, role } as any,
  });

/** a thrown `Response` is the refusal; anything else is the action's answer */
const post = (body: RequestInit) =>
  Promise.resolve(
    action({
      ...doc_args(
        new Request(`http://localhost/register/${RID}/sign`, {
          method: "POST",
          ...body,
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

/** the signing page's form */
const post_docs = (docs: object = DOCS) =>
  post({
    headers: { "content-type": "application/json" },
    body: JSON.stringify(docs),
  });

/** the signing page, where the documents' emails link */
const open_page = (): Promise<any> =>
  loader({
    ...doc_args(new Request(`http://localhost/register/${RID}/sign`)),
    params: { reg_id: RID },
    context: {} as any,
  } as any).catch((thrown: unknown) => thrown);

/** the sign-result page's retry */
const post_eid = () =>
  post({ body: new URLSearchParams({ signer_eid: "signer-1" }) });

const corporation = {
  ...READY,
  o_type: "us-npo-no-irs-letter",
  o_hq_country: "United States",
  o_ein: "123456789",
  o_incorporation_state: "Texas",
  o_articles_of_incorporation: `${STORE}/docs/u-1/articles.pdf`,
  o_good_standing_cert: `${STORE}/docs/u-1/cert.pdf`,
  o_ein_letter: `${STORE}/docs/u-1/ein.pdf`,
} satisfies Partial<Row>;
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
} satisfies Partial<Row>;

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
/** a project whose answers are saved */
const answered = { ...project, ...project_docs };
/** a project sent its W-9, and nothing else */
const w9_sent = {
  ...project,
  w9_sent_at: SEEN_AT,
  fsa_released_at: null,
} satisfies Partial<Row>;

const PACKET = {
  o_fsa_signing_url: "https://anvil.test/open",
  o_fsa_doc_eid: "doc-0",
};

const no_packet = () => {
  expect(gen_fsa_signing_url).not.toHaveBeenCalled();
  expect(weld_data_create).not.toHaveBeenCalled();
};

describe("signing page form", () => {
  test.each([
    ["international", READY, DOCS, TPL_2024],
    ["corporation", corporation, corporation_docs, "tpl-2026"],
    ["project", project, project_docs, "tpl-2026"],
  ] as const)(
    "saves the %s answers with a packet and keeps the application in review",
    async (_, row, docs, template) => {
      await seed(row);

      const res = await post_docs(docs);

      expect(res.headers.get("location")).toBe("https://anvil.test/sign");
      expect(vi.mocked(gen_fsa_signing_url).mock.calls[0].slice(2)).toEqual([
        `http://localhost/register/${RID}/sign-result`,
        template,
      ]);
      expect(await reg_get(RID)).toMatchObject({
        ...docs,
        status: "02",
        o_fsa_signing_url: "https://anvil.test/sign",
        o_fsa_doc_eid: "doc-1",
        o_fsa_template_eid: template,
      });
    }
  );

  test.each<[string, Partial<Row>, string]>([
    ["a draft", { status: "01" }, `/register/${RID}/5`],
    ["a rejected application", { status: "04" }, `/register/${RID}/5`],
    [
      "an application staff haven't sent the agreement of",
      { fsa_released_at: null },
      `/register/${RID}/5`,
    ],
    [
      "a signed agreement",
      { ...PACKET, o_fsa_signed_doc_url: "signed" },
      `/register/${RID}/5`,
    ],
    ["an approved application", { status: "03" }, "/register/success"],
    ["a 501(c)(3)", { o_type: "501c3" }, `/register/${RID}/5`],
  ])("mints nothing for %s", async (_, columns, path) => {
    await seed({ ...READY, ...columns });
    const before = await reg_get(RID);

    for (const send of [post_docs, post_eid]) {
      const res = await send();
      expect(res.status).toBe(302);
      expect(
        new URL(res.headers.get("location")!, "http://localhost").pathname
      ).toBe(path);
    }
    no_packet();
    expect(await reg_get(RID)).toEqual(before);
  });

  test("refuses another user's application with 403 and writes nothing", async () => {
    await seed();
    const before = await reg_get(RID);
    signed_in_as("mallory@test.com");

    expect((await post_docs()).status).toBe(403);
    expect((await post_eid()).status).toBe(403);
    no_packet();
    expect(await reg_get(RID)).toEqual(before);
  });

  test("an admin mints the packet in the registrant's name", async () => {
    await seed();
    signed_in_as("ops@test.com", "admin");

    const res = await post_docs();

    expect(res.headers.get("location")).toBe("https://anvil.test/sign");
    expect(vi.mocked(gen_fsa_signing_url).mock.calls[0][1]).toMatchObject({
      email: EMAIL,
      first_name: "Jane",
      role: "CEO",
      agreement: {
        registration_number: "ph-123",
        entity_type: "Nonprofit Corporation",
        project_description: "Providing humanitarian aid globally",
      },
    });
  });

  test("leaves the documents and number staff reviewed as they were", async () => {
    await seed();

    await post_docs({
      ...DOCS,
      o_registration_number: "swapped",
      o_proof_of_reg: `${STORE}/docs/u-1/swapped.pdf`,
      r_proof_of_identity: `${STORE}/docs/u-1/swapped.pdf`,
    });

    expect(await reg_get(RID)).toMatchObject({
      o_registration_number: READY.o_registration_number,
      o_proof_of_reg: READY.o_proof_of_reg,
      r_proof_of_identity: READY.r_proof_of_identity,
      o_fsa_doc_eid: "doc-1",
    });
  });

  test("refuses the agreement with an answer missing", async () => {
    await seed(project);

    const res = await post_docs({
      ...project_docs,
      o_project_purpose: undefined,
    });

    expect(res.status).toBe(400);
    no_packet();
  });

  test("an anvil failure leaves the row as it was", async () => {
    await seed();
    const before = await reg_get(RID);
    vi.mocked(gen_fsa_signing_url).mockRejectedValueOnce(new Error("anvil"));

    await expect(post_docs()).rejects.toThrow("anvil");

    expect(await reg_get(RID)).toEqual(before);
  });

  // staff reject while anvil is minting: the packet write is the
  // compare-and-set that catches it.
  test("drops a packet for an application rejected while it was minted", async () => {
    await seed();
    vi.mocked(gen_fsa_signing_url).mockImplementationOnce(async () => {
      await test_db.current!.db.update(registrations).set({
        status: "04",
        fsa_released_at: null,
        updated_at: new Date().toISOString(),
      });
      return { url: "https://anvil.test/sign", doc_eid: "doc-1" };
    });

    const res = await post_docs();

    expect(res.headers.get("location")).toBe(`/register/${RID}/5`);
    expect(await reg_get(RID)).toMatchObject({
      status: "04",
      o_fsa_signing_url: null,
      o_legal_entity_type: null,
    });
  });

  test("a U.S. agreement is never minted from the international template", async () => {
    await seed({ ...corporation, ...corporation_docs });
    for (const template of [undefined, TPL_2024]) {
      anvil_env.fsa_2026_template_id = template;
      expect((await post_docs(corporation_docs)).status).toBe(409);
      expect((await post_eid()).status).toBe(409);
    }
    no_packet();
  });
});

describe("opening the W-9", () => {
  test("goes straight to the W-9 staff sent, and writes nothing else", async () => {
    await seed(w9_sent);
    const before = await reg_get(RID);

    const res = await open_page();

    expect(res.headers.get("location")).toBe(W9_URL);
    expect(weld_fn).toHaveBeenCalledWith("reg-w9");
    expect(weld_data_fn).not.toHaveBeenCalled();
    expect(gen_fsa_signing_url).not.toHaveBeenCalled();
    expect(await reg_get(RID)).toEqual({
      ...before,
      o_w9_weld_eid: "w9-submission",
      updated_at: expect.any(String),
    });
  });

  test("comes back to the W-9 the applicant already started", async () => {
    await seed({ ...w9_sent, o_w9_weld_eid: "w9-started" });
    const before = await reg_get(RID);

    const res = await open_page();

    expect(res.headers.get("location")).toBe(`${W9_URL}/started`);
    expect(weld_data_fn).toHaveBeenCalledWith("w9-started");
    expect(weld_data_create).not.toHaveBeenCalled();
    expect(await reg_get(RID)).toEqual(before);
  });

  test("records one signed at Anvil whose return never landed", async () => {
    await seed({ ...w9_sent, o_w9_weld_eid: "w9-started" });
    vi.mocked(weld_data_fn).mockResolvedValueOnce({
      isAllComplete: true,
      isExpired: false,
      continueURL: `${W9_URL}/started`,
      documentGroup: { eid: "w9" },
    });

    expect((await open_page()).headers.get("location")).toBe(
      "/register/w9-signed?weldDataEid=w9-started"
    );
    expect(weld_data_create).not.toHaveBeenCalled();
  });

  test("starts a new one when the last expired", async () => {
    await seed({ ...w9_sent, o_w9_weld_eid: "w9-started" });
    vi.mocked(weld_data_fn).mockResolvedValueOnce({
      isAllComplete: false,
      isExpired: true,
      continueURL: `${W9_URL}/started`,
      documentGroup: null,
    });

    expect((await open_page()).headers.get("location")).toBe(W9_URL);
    expect((await reg_get(RID))?.o_w9_weld_eid).toBe("w9-submission");
  });

  test("the agreement can't be signed on a W-9's send alone", async () => {
    await seed(w9_sent);

    const res = await post_docs(project_docs);

    expect(res.headers.get("location")).toBe(`/register/${RID}/sign`);
    no_packet();
  });

  test("staff never open one in the applicant's name", async () => {
    await seed(w9_sent);
    signed_in_as("ops@test.com", "admin");

    expect((await open_page()).status).toBe(403);
    expect(weld_data_create).not.toHaveBeenCalled();
  });

  test("a failure to open it saves nothing and offers another try", async () => {
    await seed(w9_sent);
    const before = await reg_get(RID);
    vi.mocked(weld_data_create).mockRejectedValueOnce(new Error("anvil"));

    // the status whose error page has a "Try again" button
    expect((await open_page()).status).toBe(500);
    expect(await reg_get(RID)).toEqual(before);
  });

  test("a W-9 opened in another tab meanwhile stays the one to sign", async () => {
    await seed(w9_sent);
    vi.mocked(weld_data_create).mockImplementationOnce(async () => {
      await test_db.current!.db.update(registrations).set({
        o_w9_weld_eid: "w9-other-tab",
        updated_at: new Date().toISOString(),
      });
      return { eid: "w9-submission", continueURL: W9_URL } as any;
    });

    const res = await open_page();

    expect(res.headers.get("location")).toBe(`/register/${RID}/sign`);
    expect((await reg_get(RID))?.o_w9_weld_eid).toBe("w9-other-tab");
  });

  test("an application rejected while it was opened keeps none of it", async () => {
    await seed(w9_sent);
    vi.mocked(weld_data_create).mockImplementationOnce(async () => {
      await test_db.current!.db.update(registrations).set({
        status: "04",
        w9_sent_at: null,
        updated_at: new Date().toISOString(),
      });
      return { eid: "w9-submission", continueURL: W9_URL } as any;
    });

    const res = await open_page();

    expect(res.headers.get("location")).toBe(`/register/${RID}/5`);
    expect((await reg_get(RID))?.o_w9_weld_eid).toBeNull();
  });
});

describe("sign-result retry", () => {
  // a packet expired unsigned: reissued from the answers already on the row
  test.each([
    ["international", { ...READY, ...DOCS }, TPL_2024],
    ["corporation", { ...corporation, ...corporation_docs }, "tpl-2026"],
  ] as const)(
    "reissues the %s packet over the saved answers, on the current template",
    async (_, row, template) => {
      await seed({ ...row, ...PACKET, o_fsa_template_eid: "tpl-old" });

      const res = await post_eid();

      expect(res.headers.get("location")).toBe("https://anvil.test/sign");
      expect(await reg_get(RID)).toMatchObject({
        ...row,
        fsa_released_at: expect.any(String),
        o_fsa_signing_url: "https://anvil.test/sign",
        o_fsa_doc_eid: "doc-1",
        o_fsa_template_eid: template,
      });
    }
  );

  test("a signer on a different application cannot be retried", async () => {
    await seed({ ...READY, ...DOCS });
    vi.mocked(reg_id_from_signer_eid).mockResolvedValue("other-registration");
    expect((await post_eid()).status).toBe(403);
    no_packet();
  });

  test("goes back to the signing page while an answer is missing", async () => {
    await seed({ ...project, ...PACKET });

    const res = await post_eid();

    expect(res.headers.get("location")).toBe(`/register/${RID}/sign`);
    no_packet();
    expect((await reg_get(RID))?.o_fsa_doc_eid).toBe("doc-0");
  });
});

describe("signing page", () => {
  test.each([
    ["the current one", "tpl-2026", PACKET.o_fsa_signing_url],
    ["a superseded one", TPL_2024, undefined],
    ["none recorded", null, undefined],
  ] as const)(
    "offers an unsigned packet again only from the current template: %s",
    async (_, o_fsa_template_eid, resumed) => {
      await seed({ ...answered, ...PACKET, o_fsa_template_eid });

      expect(await open_page()).toMatchObject({
        id: RID,
        o_fsa_signing_url: resumed,
      });
    }
  );

  test("opens the agreement for the applicant and staff only", async () => {
    await seed();
    signed_in_as("mallory@test.com");
    expect(await open_page()).toHaveProperty("status", 403);
    signed_in_as("ops@test.com", "admin");
    expect(await open_page()).toMatchObject({ id: RID });
  });

  test("sends an application with nothing to sign to its summary", async () => {
    await seed({ ...READY, fsa_released_at: null });
    const res = (await open_page()) as Response;
    expect(res.headers.get("location")).toBe(`/register/${RID}/5`);
  });
});
