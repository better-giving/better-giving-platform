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

const routing = vi.hoisted(() => ({ on: true }));
/** the u.s. fiscal sponsorship template, unset unless a test sets it */
const us_template = vi.hoisted(() => ({
  eid: undefined as string | undefined,
}));
vi.mock("$/env", async (importOriginal) => {
  const env = await importOriginal<typeof import("$/env")>();
  return {
    ...env,
    anvil: {
      ...env.anvil,
      fsa_template_id: "international-template",
      get fsa_2026_template_id() {
        return us_template.eid;
      },
    },
    stripe: {
      ...env.stripe,
      get connect_routing() {
        return routing.on;
      },
    },
  };
});

vi.mock("#/.server/auth", async () =>
  (await import("$/auth/test-utils")).make_auth_mock({ session: true })
);

import { get_session } from "#/.server/auth";
import { create_test_db } from "$/pg/test-utils/pglite";
import { reg_loader, step_loader } from "./step-loader";

const RID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const EMAIL = "jane@test.com";

/** a 501(c)(3) past identity with a stripe account and no bank */
const STRIPE_ONLY = {
  r_first_name: "Jane",
  r_last_name: "Doe",
  o_name: "Test Org",
  r_org_role: "ceo",
  rm: "search-engines",
  o_website: "https://example.org",
  o_hq_country: "United States",
  o_designation: "Charity",
  o_type: "501c3",
  o_ein: "123456789",
  o_stripe_account_id: "acct_1",
} as const;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  routing.on = true;
  us_template.eid = undefined;
  await test_db.current!.db.delete(registrations);
  await test_db
    .current!.db.insert(registrations)
    .values({ id: RID, r_id: EMAIL, status: "01", ...STRIPE_ONLY });
  vi.mocked(get_session).mockResolvedValue({
    user: { id: "u-1", email: EMAIL, role: null } as any,
  });
});

const args = (path: string) => {
  const url = new URL(`http://localhost/register/${RID}/${path}`);
  return {
    request: new Request(url),
    url,
    params: { reg_id: RID },
    context: {} as any,
  } as any;
};

test("neither the layout nor the step exposes a held signing packet", async () => {
  await test_db.current!.db.update(registrations).set({
    o_type: "us-npo-no-irs-letter",
    o_fsa_doc_eid: "stale",
    o_fsa_signing_url: "https://anvil.test/open",
    o_fsa_signed_doc_url: "https://anvil.test/signed",
  });
  const hidden = {
    o_fsa_doc_eid: undefined,
    o_fsa_signing_url: undefined,
    o_fsa_signed_doc_url: undefined,
  };
  expect(await reg_loader(args("1"))).toMatchObject({ reg: hidden });
  expect(await step_loader(1)(args("1"))).toMatchObject(hidden);
});

const RELEASED_AT = "2026-09-01T00:00:00.000Z";
const HELD = {
  o_fsa_doc_eid: "doc-1",
  o_fsa_signing_url: "https://anvil.test/open",
  o_fsa_signed_doc_url: "https://anvil.test/signed",
};
const UNSIGNED = { ...HELD, o_fsa_signed_doc_url: null };

test.each<[string, string | undefined, object, object]>([
  [
    "an `other` application keeps its packet",
    undefined,
    { o_type: "other", ...HELD },
    HELD,
  ],
  [
    "a released, signed agreement stays visible with no template configured",
    undefined,
    { fsa_released_at: RELEASED_AT, ...HELD },
    HELD,
  ],
  [
    "a released packet on the configured template stays open",
    "us-template",
    {
      fsa_released_at: RELEASED_AT,
      ...UNSIGNED,
      o_fsa_template_eid: "us-template",
    },
    { o_fsa_doc_eid: "doc-1", o_fsa_signing_url: HELD.o_fsa_signing_url },
  ],
  [
    "a released packet on another template loses its link, not its release",
    "us-template",
    {
      fsa_released_at: RELEASED_AT,
      ...UNSIGNED,
      o_fsa_template_eid: "old-template",
    },
    {
      fsa_released_at: expect.any(String),
      o_fsa_doc_eid: undefined,
      o_fsa_signing_url: undefined,
    },
  ],
  [
    "a released packet with no link yet keeps its doc id",
    "us-template",
    { fsa_released_at: RELEASED_AT, o_fsa_doc_eid: "doc-1" },
    { fsa_released_at: expect.any(String), o_fsa_doc_eid: "doc-1" },
  ],
  [
    "a released U.S. packet is withheld when both templates share an ID",
    "international-template",
    {
      fsa_released_at: RELEASED_AT,
      ...UNSIGNED,
      o_fsa_template_eid: "international-template",
    },
    {
      fsa_released_at: null,
      o_fsa_doc_eid: undefined,
      o_fsa_signing_url: undefined,
    },
  ],
  [
    "a released, unsigned packet is withheld with no template configured",
    undefined,
    { fsa_released_at: RELEASED_AT, ...UNSIGNED },
    {
      fsa_released_at: null,
      o_fsa_doc_eid: undefined,
      o_fsa_signing_url: undefined,
    },
  ],
])("%s", async (_, template, columns, shown) => {
  us_template.eid = template;
  await test_db
    .current!.db.update(registrations)
    .set({ o_type: "us-model-c", ...columns });

  expect(await reg_loader(args("1"))).toMatchObject({ reg: shown });
  expect(await step_loader(1)(args("1"))).toMatchObject(shown);
});

describe("step_loader", () => {
  test("opens the summary to a stripe-only application while routing is on", async () => {
    const res = await step_loader(5)(args("5"));

    expect(res).not.toBeInstanceOf(Response);
  });

  // stripe pays nobody with routing off, so the account is no answer to banking
  test("sends a stripe-only application back to banking while routing is off", async () => {
    routing.on = false;

    const res = (await step_loader(5)(args("5"))) as Response;

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("../4");
  });

  // step 4 would send it straight back to the summary: a redirect loop
  test("opens the summary to a submitted stripe-only application while routing is off", async () => {
    routing.on = false;
    await test_db.current!.db.update(registrations).set({ status: "02" });

    const res = await step_loader(5)(args("5"));

    expect(res).not.toBeInstanceOf(Response);
  });

  test("opens the summary to a submitted application whose stripe account was disconnected", async () => {
    await test_db
      .current!.db.update(registrations)
      .set({ status: "02", o_stripe_account_id: null });

    const res = await step_loader(5)(args("5"));

    expect(res).not.toBeInstanceOf(Response);
  });

  test("still sends a submitted application from a step to its summary", async () => {
    routing.on = false;
    await test_db.current!.db.update(registrations).set({ status: "02" });

    const res = (await step_loader(4)(args("4"))) as Response;

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`/register/${RID}/5`);
  });
});

describe("reg_loader", () => {
  // the step bar is drawn client-side, which cannot read the switch itself
  test.each([true, false])(
    "hands the chrome the routing switch: %s",
    async (on) => {
      routing.on = on;

      const res = await reg_loader(args("5"));

      expect(res).toMatchObject({ connect_routing: on });
    }
  );
});
