import { createFormData } from "remix-hook-form";
import { safeParse } from "valibot";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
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

vi.mock("#/.server/cookie", () => ({
  reg_cookie: {
    parse: vi.fn(async () => ({})),
    serialize: vi.fn(async () => "bg-registration=x"),
  },
}));

import { get_session } from "#/.server/auth";
import { loader } from "#/routes/_app.register.$reg_id.identity/api";
import { reg_new, reg_start_fv, type TStatus } from "@/reg/schema";
import { reg_get } from "$/pg/queries/registration";
import { create_test_db } from "$/pg/test-utils/pglite";
import { change_identity } from "./change-identity";

const RID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const EMAIL = "jane@test.com";
const URL_ = new URL(`http://localhost/register/${RID}/identity`);

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  await test_db.current!.db.delete(registrations);
  vi.mocked(get_session).mockResolvedValue({
    user: { id: "u-1", email: EMAIL, role: null } as any,
  });
});

/** a 501(c)(3) through contact, org and identity, with a bank */
const seed = (status: TStatus) =>
  test_db.current!.db.insert(registrations).values({
    id: RID,
    r_id: EMAIL,
    status,
    status_rejected_reason:
      status === "04" ? "EIN could not be verified" : null,
    status_approved_npo_id: status === "03" ? 42 : null,
    r_first_name: "Jane",
    r_last_name: "Doe",
    o_name: "Test Org",
    r_org_role: "ceo",
    rm: "other",
    o_website: "https://test.org",
    o_hq_country: "United States",
    o_designation: "charity",
    o_type: "501c3",
    o_ein: "123456789",
    o_bank_id: "777",
    o_bank_statement: "https://s/b.pdf",
  });

const reidentify = (
  identity: Record<string, string> = { o_type: "501c3", o_ein: "987654321" }
) =>
  Promise.resolve(
    change_identity(
      new Request(URL_, { method: "POST" }),
      URL_,
      RID,
      createFormData(identity)
    )
  ).catch((thrown: unknown) => {
    if (thrown instanceof Response) return thrown;
    throw thrown;
  });

test("leaving the project path detaches its documents, payout details and agreement", async () => {
  await seed("01");
  await test_db.current!.db.update(registrations).set({
    o_type: "us-model-c",
    o_ein: null,
    o_w9_doc_eid: "signed-w9",
    o_w9_weld_eid: "weld",
    o_responsible_individuals: [
      {
        name: "Jane Doe",
        role: "Chair",
        email: EMAIL,
        id_doc: "https://s/id.pdf",
      },
    ],
    o_payout_holder_type: "person",
    o_payout_holder_name: "Jane Doe",
    o_budget_amount: 400,
    o_budget_costs: "Books",
    o_budget_doc: "https://s/budget.pdf",
    o_fsa_signing_url: "https://anvil.test/sign",
    o_fsa_doc_eid: "legacy-packet",
    fsa_review_requested_at: "2026-09-01T00:00:00.000Z",
    fsa_released_at: "2026-09-02T00:00:00.000Z",
    fsa_alerted_at: "2026-09-01T00:00:00.000Z",
  });
  await reidentify();
  expect(await reg_get(RID)).toMatchObject({
    o_type: "501c3",
    o_w9_doc_eid: null,
    o_w9_weld_eid: null,
    o_responsible_individuals: null,
    o_payout_holder_type: null,
    o_payout_holder_name: null,
    o_budget_amount: null,
    o_budget_costs: null,
    o_budget_doc: null,
    o_fsa_signing_url: null,
    o_fsa_doc_eid: null,
    o_fsa_template_eid: null,
    fsa_review_requested_at: null,
    fsa_released_at: null,
    fsa_alerted_at: "2026-09-01T00:00:00.000Z",
  });
});

test.each(["United States", "US", "Unknown"])(
  "another country rejects %s on the form and at creation",
  (o_hq_country) => {
    const identity = {
      o_type: "other",
      o_hq_country,
      o_registration_number: "ab-12",
    };
    expect(safeParse(reg_start_fv, identity).success).toBe(false);
    expect(safeParse(reg_new, { ...identity, r_id: EMAIL }).success).toBe(
      false
    );
  }
);

const open = () =>
  loader({
    params: { reg_id: RID },
    request: new Request(URL_),
    url: URL_,
  } as any);

const location = (res: unknown) =>
  res instanceof Response ? res.headers.get("location") : null;

// the rejection mail asks the applicant to rectify and resubmit; a wrong
// identity is the commonest thing to rectify
describe("a rejected application", () => {
  test("opens the identity form", async () => {
    await seed("04");

    const res = await open();

    expect(location(res)).toBeNull();
    expect(res).toMatchObject({ values: { o_ein: "123456789" } });
  });

  test("takes the new identity and goes back to draft, as any edit does", async () => {
    await seed("04");

    const res = await reidentify();

    expect(location(res)).toBe("../5");
    const row = await reg_get(RID);
    expect(row?.o_ein).toBe("987654321");
    expect(row?.status).toBe("01");
  });
});

describe.each<TStatus>(["02", "03"])("a %s application", (status) => {
  test("keeps the identity form shut", async () => {
    await seed(status);

    expect(location(await open())).toMatch(
      status === "02" ? /\/5$/ : /success/
    );
  });

  test("refuses an identity change, leaving the row as it was", async () => {
    await seed(status);

    const res = await reidentify();

    expect(location(res)).toMatch(status === "02" ? /\/5$/ : /success/);
    const row = await reg_get(RID);
    expect(row?.o_ein).toBe("123456789");
    expect(row?.status).toBe(status);
  });
});

test("a 501(c)(3) that is really a project drops its EIN", async () => {
  await seed("01");

  await reidentify({ o_type: "us-model-c" });

  expect(await reg_get(RID)).toMatchObject({
    o_type: "us-model-c",
    o_hq_country: "United States",
    o_ein: null,
  });
});

/** every column a new identity of the same type clears, each holding a value */
const ON_FILE = {
  fsa_review_requested_at: "2026-09-01T00:00:00.000Z",
  fsa_released_at: "2026-09-02T00:00:00.000Z",
  o_w9_weld_eid: "weld",
  o_fsa_template_eid: "us-template",
  o_fsa_signing_url: "https://anvil.test/sign",
  o_fsa_signed_doc_url: "https://anvil.test/signed",
  o_fsa_doc_eid: "packet",
  o_legal_entity_type: "Nonprofit corporation",
  o_proof_of_reg: "https://s/registration.pdf",
  o_legal_name: "Test Org Inc",
  o_jurisdiction: "Delaware",
  o_incorporation_state: "Delaware",
  o_articles_of_incorporation: "https://s/articles.pdf",
  o_good_standing_cert: "https://s/good-standing.pdf",
  o_ein_letter: "https://s/ein-letter.pdf",
};

const NO_IRS_LETTER = {
  o_type: "us-npo-no-irs-letter",
  o_ein: "123456789",
} as const;

const KENYAN = {
  o_type: "other",
  o_hq_country: "Kenya",
  o_ein: null,
  o_registration_number: "kn-123",
} as const;

type TStored = Partial<typeof registrations.$inferInsert>;

const seed_on_file = async (stored: TStored) => {
  await seed("01");
  await test_db
    .current!.db.update(registrations)
    .set({ ...ON_FILE, ...stored });
};

test.each<[string, TStored, Record<string, string>]>([
  ["a 501(c)(3)", {}, { o_type: "501c3", o_ein: "123456789" }],
  ["a nonprofit without an IRS letter", NO_IRS_LETTER, NO_IRS_LETTER],
  [
    "a project",
    { o_type: "us-model-c", o_ein: null } as const,
    { o_type: "us-model-c" },
  ],
  [
    "an international organization",
    KENYAN,
    {
      o_type: "other",
      o_hq_country: "Kenya",
      o_registration_number: "kn-123",
    },
  ],
])(
  "%s saving the same identity keeps its review, release and agreement",
  async (_, stored, identity) => {
    await seed_on_file(stored);

    expect(location(await reidentify(identity))).toMatch(/^\.\.\/\d$/);

    expect(await reg_get(RID)).toMatchObject(ON_FILE);
  }
);

test.each<[string, TStored, Record<string, string>, TStored]>([
  [
    "EIN",
    NO_IRS_LETTER,
    { o_type: "us-npo-no-irs-letter", o_ein: "987654321" },
    { o_ein: "987654321" },
  ],
  [
    "registration number",
    KENYAN,
    {
      o_type: "other",
      o_hq_country: "Kenya",
      o_registration_number: "kn-999",
    },
    { o_registration_number: "kn-999" },
  ],
  [
    "country",
    KENYAN,
    {
      o_type: "other",
      o_hq_country: "Uganda",
      o_registration_number: "kn-123",
    },
    { o_hq_country: "Uganda" },
  ],
])(
  "a new %s under the same type clears review, release and agreement",
  async (_, stored, identity, moved) => {
    await seed_on_file(stored);

    await reidentify(identity);

    expect(await reg_get(RID)).toMatchObject({
      ...moved,
      ...Object.fromEntries(Object.keys(ON_FILE).map((k) => [k, null])),
    });
  }
);
