import { asc, eq } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import type { IMsg } from "@/queue/types";
import { user } from "$/pg/schema/auth";
import { banking_apps } from "$/pg/schema/banking";
import { hosted_sites } from "$/pg/schema/hosted-sites";
import { npo_status_audit, npos } from "$/pg/schema/npo";
import { registrations } from "$/pg/schema/registration";
import { user_npo_memberships } from "$/pg/schema/user";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({
  current: null as TestDb | null,
  before_update: () => {},
}));
const enqueued = vi.hoisted(() => [] as IMsg[]);
const scheduled = vi.hoisted(() => [] as IMsg[]);
const send_email = vi.hoisted(() =>
  vi.fn(async (_: { subject: string; to: string[] }) => ({ data: null }))
);

vi.mock("$/pg/db", () => ({
  db: new Proxy(
    {},
    {
      get(_, prop) {
        const real = test_db.current?.db;
        if (!real) throw new Error("test_db not initialized");
        if (prop === "update") test_db.before_update();
        return (real as any)[prop];
      },
    }
  ),
}));

// the dedupe window stays real: it decides whether a repeat is announced
vi.mock("$/kit/queue", async (orig) => ({
  ...(await orig<typeof import("$/kit/queue")>()),
  enqueue: vi.fn(async (...msgs: IMsg[]) => {
    enqueued.push(...msgs);
  }),
  schedule: vi.fn(async (...msgs: IMsg[]) => {
    scheduled.push(...msgs);
  }),
}));

// real reads, unless a test lands another write right after one
vi.mock("$/pg/queries/registration", async (orig) => {
  const real = await orig<typeof import("$/pg/queries/registration")>();
  return { ...real, reg_get: vi.fn(real.reg_get) };
});

// hosting is off unless a test turns it on
const hosting = vi.hoisted(() => ({ on: false }));
vi.mock("$/hosting/client", async (orig) => ({
  ...(await orig<typeof import("$/hosting/client")>()),
  hosting_client: () => (hosting.on ? ({} as never) : null),
}));

vi.mock("$/kit/wise", () => ({
  wise: {
    v2_account: vi.fn(async () => ({
      longAccountSummary: "Test Bank ***1234",
      accountNumber: "***1234",
      name: { fullName: "Test Bank" },
      address: { city: "Austin", country: "US" },
      details: { abartn: "111000025" },
    })),
  },
}));

const templates = vi.hoisted(() => ({
  fsa_template_id: "international",
  fsa_2026_template_id: "us" as string | undefined,
}));
const routing = vi.hoisted(() => ({ on: true }));
vi.mock("$/env", async (importOriginal) => {
  const env = await importOriginal<typeof import("$/env")>();
  return {
    ...env,
    anvil: templates,
    stripe: {
      ...env.stripe,
      get connect_routing() {
        return routing.on;
      },
    },
  };
});

// the delivery half: the handler the approval's payload lands in, with its
// outbound calls stubbed so only its branching is exercised.
vi.mock("$/email", () => ({
  send_email,
  send_email_or_throw: vi.fn(),
  sender: "test <test@test.com>",
}));
vi.mock("$/kit/slack", () => ({
  bg_sales: { send_alert: vi.fn(async () => ({ status: 200 })) },
}));
vi.mock("#/routes/api.q-handler.$event/handle-reg/hubspot", () => ({
  create_deal: vi.fn(async () => ({})),
  update_or_create_company: vi.fn(async () => ({ id: "c-1" })),
  update_or_create_contact: vi.fn(async () => ({ id: "p-1" })),
}));
vi.mock("#/.server/auth/auth", () => ({ auth: {} }));
const report_error = vi.hoisted(() => vi.fn());
vi.mock("@/errors/report", () => ({ report_error }));
const accounts = vi.hoisted(() => ({ retrieve: vi.fn() }));
vi.mock("$/kit/stripe", () => ({ stripe: { accounts } }));

import type { ReactNode } from "react";
import { render } from "react-email";
import Stripe from "stripe";
import { user_ctx } from "#/.server/auth";
import { handle_reg_updated } from "#/routes/api.q-handler.$event/handle-reg";
import { update_or_create_company } from "#/routes/api.q-handler.$event/handle-reg/hubspot";
import { DEDUPE_WINDOW_MS, enqueue } from "$/kit/queue";
import { bg_sales } from "$/kit/slack";
import { wise } from "$/kit/wise";
import { reg_get } from "$/pg/queries/registration";
import { create_test_db } from "$/pg/test-utils/pglite";
import { action } from "./route";

const RID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const EMAIL = "jane@test.com";

/** every step answered and submitted */
const IN_REVIEW = {
  id: RID,
  r_id: EMAIL,
  status: "02",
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
  o_bank_id: "999",
  o_bank_statement: "https://example.com/bank.pdf",
} as const;

/** an account stripe has heard nothing from yet */
const NOT_READY = {
  charges_enabled: false,
  payouts_enabled: false,
  details_submitted: false,
  requirements: { currently_due: [] },
};

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  test_db.before_update = () => {};
  routing.on = true;
  hosting.on = false;
  scheduled.length = 0;
  const db = test_db.current!.db;
  await db.delete(user_npo_memberships);
  await db.delete(banking_apps);
  await db.delete(registrations);
  await db.delete(npo_status_audit);
  await db.delete(hosted_sites);
  await db.delete(npos);
  await db.delete(user);
  enqueued.length = 0;
  send_email.mockClear();
  report_error.mockClear();
  vi.mocked(wise.v2_account).mockClear();
  accounts.retrieve.mockReset().mockResolvedValue(NOT_READY);

  await db.insert(user).values({
    id: "u-1",
    name: "Jane Doe",
    email: EMAIL,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    first_name: "Jane",
    last_name: "Doe",
  });
  await db.insert(registrations).values(IN_REVIEW);
});

afterEach(() => {
  vi.useRealTimers();
});

/** a thrown `Response` is the refusal; anything else is the action's answer */
const verdict = (
  type: "approved" | "rejected",
  reason = "no",
  actor?: string,
  id = RID
) =>
  Promise.resolve(
    action({
      request: new Request(
        `http://localhost/platform/applications/${id}/${type}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(type === "rejected" ? { reason } : {}),
        }
      ),
      params: { id, verdict: type },
      context: actor
        ? {
            get: (k: unknown) =>
              k === user_ctx ? { email: actor } : undefined,
          }
        : ({} as any),
    } as any)
  ).then(
    (res) => res as Response,
    (thrown: unknown) => {
      if (thrown instanceof Response) return thrown;
      throw thrown;
    }
  );

/** the verdict as if it committed before qstash's dedupe window */
const age_past_dedupe = () =>
  test_db.current!.db.update(registrations).set({
    updated_at: new Date(Date.now() - DEDUPE_WINDOW_MS - 1000).toISOString(),
  });

const reg_updates = () => enqueued.filter((m) => m.id === "reg-updated");
const dedupe_keys = (kind: string) =>
  new Set(enqueued.filter((m) => m.id === kind).map((m) => m.dedupe));

const project = {
  ...IN_REVIEW,
  o_type: "us-model-c",
  o_ein: null,
  o_name: "Reading project",
  o_legal_name: "Jane Doe",
  o_legal_entity_type: "Individual",
  o_jurisdiction: "Maine",
  o_project_name: "Reading project",
  o_project_purpose: "Literacy",
  o_project_activities: "Tutoring",
  o_project_locations: "Schools",
  o_results_publication: "Annual report",
  o_responsible_individuals: [
    {
      name: "Jane Doe",
      email: EMAIL,
      role: "Chair",
      id_doc: "https://s/id.pdf",
    },
  ],
  o_budget_amount: 500,
  o_w9_doc_eid: "w9",
  o_payout_holder_type: "grantee",
  fsa_released_at: "2026-12-23T10:00:00.000Z",
  o_fsa_signing_url: "https://s/sign",
  o_fsa_signed_doc_url: "https://s/signed",
} satisfies typeof registrations.$inferInsert;

const no_irs_letter = {
  ...project,
  o_type: "us-npo-no-irs-letter",
  o_ein: "123456789",
  o_registration_number: null,
  o_legal_entity_type: "Nonprofit corporation",
  o_incorporation_state: "Delaware",
  o_articles_of_incorporation: "r2://private/docs/u-1/articles.pdf",
  o_good_standing_cert: "r2://private/docs/u-1/good-standing.pdf",
  o_ein_letter: "r2://private/docs/u-1/ein-letter.pdf",
  o_project_budget_summary: "salaries and supplies",
  o_project_individuals: "Jane Doe",
} satisfies typeof registrations.$inferInsert;

const international = {
  ...IN_REVIEW,
  o_type: "other",
  o_ein: null,
  o_hq_country: "Kenya",
  o_registration_number: "kn-123",
  o_legal_entity_type: "Trust",
  o_project_description: "Clean water for rural schools",
  r_proof_of_identity: "https://s/passport.pdf",
  o_proof_of_reg: "https://s/registration.pdf",
  fsa_released_at: "2026-12-23T10:00:00.000Z",
  o_fsa_signing_url: "https://s/sign",
  o_fsa_signed_doc_url: "https://s/signed",
} satisfies typeof registrations.$inferInsert;

describe("sending the agreement", () => {
  const version = "2026-12-23T09:00:00.000Z";
  /** in review with every answer in, and nothing sent or signed */
  const unsent = async (
    fields: Partial<typeof registrations.$inferInsert> = project
  ) => {
    await test_db.current!.db.update(registrations).set({
      ...fields,
      updated_at: version,
      fsa_released_at: null,
      o_fsa_signing_url: null,
      o_fsa_signed_doc_url: null,
    });
    return (await reg_get(RID))!;
  };
  const release = async (updated_at: string | null | undefined = version) => {
    const res = await Promise.resolve(
      action({
        request: new Request(
          `http://localhost/platform/applications/${RID}/release`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ updated_at }),
          }
        ),
        params: { id: RID, verdict: "release" },
        context: {},
      } as any)
    ).catch((err: unknown) => {
      if (err instanceof Response) return err;
      throw err;
    });
    return (res as Response).status;
  };

  test.each([
    // the applicant signs the w-9 on the way to the agreement
    ["a project with no W-9 yet", { ...project, o_w9_doc_eid: null }],
    ["a nonprofit without an IRS letter", no_irs_letter],
    ["an international organization", international],
  ] as const)(
    "%s is sent its agreement and stays in review",
    async (_, fields) => {
      await unsent(fields);

      expect(await release()).toBe(302);

      const row = await reg_get(RID);
      expect(row?.fsa_released_at).toBeTruthy();
      expect(row).toMatchObject({ status: "02", status_approved_npo_id: null });
      expect(enqueued).toHaveLength(1);
      await handle_reg_updated(enqueued[0]!.payload as any);
      expect(send_email.mock.calls.map(([m]) => m)).toEqual([
        expect.objectContaining({
          to: [EMAIL],
          subject: "Your fiscal sponsorship agreement is ready to sign",
        }),
      ]);
      expect(await test_db.current!.db.select().from(npos)).toEqual([]);
    }
  );

  test("sending again mails the link again and keeps the packet the applicant opened", async () => {
    await unsent();
    await release();
    const packet = { o_fsa_doc_eid: "doc", o_fsa_signing_url: "https://s/s" };
    await test_db
      .current!.db.update(registrations)
      .set({ ...packet, updated_at: "2026-12-23T11:00:00.000Z" });

    // the page still open from the first send
    expect(await release()).toBe(409);
    expect(await release("2026-12-23T11:00:00.000Z")).toBe(302);

    expect(await reg_get(RID)).toMatchObject({ status: "02", ...packet });
    expect(reg_updates()).toHaveLength(2);
    // the queue drops a repeat that carries the first send's key
    expect(dedupe_keys("reg-updated").size).toBe(2);
  });

  test("an answer saved while the release is being written keeps it unsent", async () => {
    const read = await unsent();
    vi.mocked(reg_get).mockImplementationOnce(async () => {
      await test_db.current!.db.update(registrations).set({
        o_project_purpose: "Arts",
        updated_at: "2026-12-23T09:00:01.000Z",
      });
      return read;
    });

    expect(await release()).toBe(409);
    expect(await reg_get(RID)).toMatchObject({
      fsa_released_at: null,
      o_project_purpose: "Arts",
    });
    expect(enqueued).toHaveLength(0);
  });

  test("staff cannot send an agreement without a distinct U.S. template", async () => {
    await unsent();
    try {
      for (const missing of [undefined, templates.fsa_template_id]) {
        templates.fsa_2026_template_id = missing;
        expect(await release()).toBe(409);
        expect((await reg_get(RID))?.fsa_released_at).toBeNull();
      }
    } finally {
      templates.fsa_2026_template_id = "us";
    }
  });

  test.each([
    ["with an answer missing", { o_budget_amount: null }],
    ["still a draft", { status: "01" }],
    ["already signed", { o_fsa_signed_doc_url: "https://s/signed" }],
    ["that needs no agreement", { ...IN_REVIEW, o_ein: "123456789" }],
  ] as const)("an application %s is not sent one", async (_, change) => {
    await unsent();
    await test_db
      .current!.db.update(registrations)
      .set({ ...change, updated_at: version });

    expect(await release()).toBe(409);

    expect((await reg_get(RID))?.fsa_released_at).toBeNull();
    expect(enqueued).toHaveLength(0);
  });
});

describe("the applicant's signature", () => {
  const alert = vi.mocked(bg_sales.send_alert);
  /** what the signing webhook announces */
  const signed = async (
    fields: Partial<typeof registrations.$inferInsert> = project
  ) => {
    await test_db.current!.db.update(registrations).set(fields);
    alert.mockClear();
    return (await reg_get(RID))! as Parameters<typeof handle_reg_updated>[0];
  };

  test("approves the application staff sent the agreement for, once", async () => {
    const row = await signed();

    await handle_reg_updated(row);
    await handle_reg_updated(row);

    const listed = await test_db.current!.db.select().from(npos);
    expect(listed).toMatchObject([{ name: project.o_name }]);
    expect(await reg_get(RID)).toMatchObject({
      status: "03",
      status_approved_npo_id: listed[0]!.id,
    });
    expect(reg_updates().map((m) => m.payload)).toEqual([
      expect.objectContaining({ id: RID, status: "03" }),
    ]);
    expect(alert).not.toHaveBeenCalled();
    expect(report_error).not.toHaveBeenCalled();
  });

  test.each([
    ["rejected", { status: "04", fsa_released_at: null }],
    // rejected and submitted again: staff review it before it is approved
    ["submitted again", { fsa_released_at: null }],
  ] as const)(
    "approves nothing when the application was %s before the message arrived",
    async (_, change) => {
      const row = await signed();
      await test_db.current!.db.update(registrations).set(change);

      await handle_reg_updated(row);

      expect(await test_db.current!.db.select().from(npos)).toEqual([]);
      expect(await reg_get(RID)).toMatchObject(change);
      expect(alert).not.toHaveBeenCalled();
    }
  );

  test.each([
    [
      "wise can't return the account",
      project,
      () => vi.mocked(wise.v2_account).mockRejectedValueOnce(new Error("503")),
      "503",
    ],
    [
      "its Stripe account was disconnected",
      { ...project, o_bank_id: null, o_bank_statement: null },
      () => {},
      "signed registration has incomplete steps",
    ],
    [
      "another application holds its Stripe account",
      { ...project, o_stripe_account_id: "acct_taken" },
      () =>
        test_db.current!.db.insert(registrations).values({
          ...IN_REVIEW,
          id: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
          o_stripe_account_id: "acct_taken",
        }),
      expect.stringMatching(/^409: stripe account acct_taken/),
    ],
  ] as const)(
    "tells staff to approve by hand when %s",
    async (_, fields, break_it, message) => {
      const row = await signed(fields);
      await break_it();

      await handle_reg_updated(row);

      expect(await test_db.current!.db.select().from(npos)).toEqual([]);
      expect((await reg_get(RID))?.status).toBe("02");
      expect(report_error).toHaveBeenCalledWith(
        expect.objectContaining({ message }),
        { reg_id: RID, during: "approval on signature" }
      );
      expect(alert).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          title: "A signed application needs approval by hand",
          action: expect.objectContaining({
            url: expect.stringContaining(`/platform/applications/${RID}`),
          }),
        })
      );
    }
  );

  test("still files the company when that alert is refused, and staff can approve by hand", async () => {
    const row = await signed();
    const refusal = new Error("slack invalid_auth");
    vi.mocked(wise.v2_account).mockRejectedValueOnce(new Error("503"));
    alert.mockRejectedValueOnce(refusal);
    vi.mocked(update_or_create_company).mockClear();

    await handle_reg_updated(row);

    expect(report_error).toHaveBeenCalledWith(refusal, {
      reg_id: RID,
      during: "signed alert",
    });
    expect(update_or_create_company).toHaveBeenCalledOnce();
    expect((await verdict("approved")).status).toBe(302);
    expect((await reg_get(RID))?.status).toBe("03");
  });
});

describe("approve", () => {
  test("keeps the project grantee number off the company record", async () => {
    await test_db
      .current!.db.update(registrations)
      .set({ ...project, o_registration_number: "123456789", status: "01" });
    await handle_reg_updated((await reg_get(RID))!);
    expect(update_or_create_company).toHaveBeenCalledWith(
      RID,
      expect.objectContaining({ name: project.o_name })
    );
    expect(
      vi.mocked(update_or_create_company).mock.lastCall?.[1]
    ).not.toHaveProperty("ein_or_charity_registration_number");
  });
  test("projects with shared or missing grantee numbers get independent listing keys", async () => {
    const db = test_db.current!.db;
    const number = "123456789";
    const projects = [number, number, null].map((o_registration_number, i) => ({
      ...project,
      id: crypto.randomUUID(),
      o_bank_id: String(800 + i),
      o_registration_number,
    }));
    await db.insert(registrations).values(projects);
    for (const { id, o_registration_number } of projects) {
      expect((await verdict("approved", "no", undefined, id)).status).toBe(302);
      expect((await reg_get(id))?.o_registration_number).toBe(
        o_registration_number
      );
    }
    const listings = await db.select().from(npos);
    expect(listings).toHaveLength(3);
    for (const listing of listings) {
      expect(listing.registration_number).toMatch(/^project:/);
    }
  });

  test.each([
    [
      "a sponsored project waits for a wire staff send",
      project,
      { fiscal_sponsored: true, payout_method: "manual_wire" },
    ],
    [
      "a 501(c)(3) is unsponsored and paid by the grants run",
      {},
      { fiscal_sponsored: false, payout_method: "wise" },
    ],
    [
      "a nonprofit without an IRS letter is sponsored and paid by the grants run",
      no_irs_letter,
      {
        registration_number: "123456789",
        fiscal_sponsored: true,
        payout_method: "wise",
      },
    ],
    [
      "an international organization is sponsored and paid by the grants run",
      international,
      { fiscal_sponsored: true, payout_method: "wise" },
    ],
  ] as const)("%s", async (_, fields, listing) => {
    const db = test_db.current!.db;
    await db.update(registrations).set({ ...IN_REVIEW, ...fields });
    expect((await verdict("approved")).status).toBe(302);
    expect(await db.select().from(npos)).toMatchObject([listing]);
  });

  test.each([
    [
      "a project whose agreement is unsigned is not approved",
      { ...project, o_fsa_signed_doc_url: null },
    ],
    [
      "a nonprofit without an IRS letter whose agreement is unsigned is not approved",
      { ...no_irs_letter, o_fsa_signed_doc_url: null },
    ],
    [
      "an international organization whose agreement is unsigned is not approved",
      { ...international, o_fsa_signed_doc_url: null },
    ],
  ] as const)("%s", async (_, fields) => {
    const db = test_db.current!.db;
    await db.update(registrations).set({ ...IN_REVIEW, ...fields });

    const res = await verdict("approved");

    expect(res.status).toBe(409);
    expect(await res.text()).toMatch(/agreement isn't signed/);
    expect(await db.select().from(npos)).toEqual([]);
    expect((await reg_get(RID))?.status).toBe("02");
  });

  test("approval files the registration's bank as the default, and refuses nothing over whose account it is", async () => {
    const res = await verdict("approved");

    expect(res.status).toBe(302);
    const db = test_db.current!.db;
    expect(await db.select().from(npos)).toHaveLength(1);
    const banks = await db.select().from(banking_apps);
    expect(banks).toHaveLength(1);
    expect(banks[0]?.status).toBe("default");
    expect((await reg_get(RID))?.status).toBe("03");
  });

  test("enqueues the approved row, which mails the approval", async () => {
    const res = await verdict("approved");

    expect(res.status).toBe(302);
    const [m] = reg_updates();
    const npo_id = (await reg_get(RID))?.status_approved_npo_id;
    expect(m.payload).toMatchObject({
      id: RID,
      status: "03",
      status_approved_npo_id: npo_id,
    });

    await handle_reg_updated(m.payload as any);

    expect(send_email).toHaveBeenCalledOnce();
    expect(send_email.mock.calls[0][0]).toMatchObject({
      to: [EMAIL],
      subject: expect.stringMatching(/has been created/),
    });
  });

  // reg-updated is at-most-once: a transient wise error thrown ahead of the
  // mail would lose it for good.
  test("mails the approval when the bank lookup throws", async () => {
    await verdict("approved");
    const [m] = reg_updates();
    vi.mocked(wise.v2_account).mockRejectedValueOnce(new Error("wise 503"));

    await handle_reg_updated(m.payload as any);

    expect(send_email.mock.calls[0][0]).toMatchObject({
      to: [EMAIL],
      subject: expect.stringMatching(/has been created/),
    });
    expect(report_error).toHaveBeenCalledOnce();
  });

  // the transaction commits before the enqueue; a publish that throws leaves
  // an npo with no banking review and no approval mail.
  test("a retry after the enqueue threw succeeds and enqueues", async () => {
    vi.mocked(enqueue).mockRejectedValueOnce(new Error("qstash down"));
    await expect(verdict("approved")).rejects.toThrow("qstash down");

    const res = await verdict("approved");

    expect(res.status).toBe(302);
    const npo_id = (await reg_get(RID))?.status_approved_npo_id;
    const [bank] = await test_db.current!.db.select().from(banking_apps);
    expect(enqueued.map((m) => [m.id, m.payload])).toEqual([
      [
        "banking-new",
        // the notice names the account filed with the application, and when
        {
          npo_id,
          bank_id: IN_REVIEW.o_bank_id,
          bank_summary: "Test Bank ***1234",
          changed_at: bank!.date_created,
        },
      ],
      ["reg-updated", expect.objectContaining({ id: RID, status: "03" })],
    ]);
    expect(await test_db.current!.db.select().from(npos)).toHaveLength(1);
  });

  test("copies the registration's stripe account onto the new npo", async () => {
    const db = test_db.current!.db;
    await db.update(registrations).set({ o_stripe_account_id: "acct_test123" });

    await verdict("approved");

    const [npo] = await db.select().from(npos);
    expect(npo).toMatchObject({
      stripe_account_id: "acct_test123",
      stripe_charges_enabled: false,
      stripe_payouts_enabled: false,
      stripe_details_submitted: false,
      stripe_requirements_due: [],
    });
  });

  test("a registration with no stripe account approves into an npo with none", async () => {
    await verdict("approved");

    const [npo] = await test_db.current!.db.select().from(npos);
    expect(npo?.stripe_account_id).toBeNull();
    expect(accounts.retrieve).not.toHaveBeenCalled();
  });

  describe("a stripe-only registration", () => {
    const stripe_only = () =>
      test_db.current!.db.update(registrations).set({
        o_bank_id: null,
        o_bank_statement: null,
        o_stripe_account_id: "acct_only",
      });

    test("approves into an npo with no bank, without asking wise", async () => {
      await stripe_only();

      const res = await verdict("approved");

      expect(res.status).toBe(302);
      const db = test_db.current!.db;
      const [npo] = await db.select().from(npos);
      expect(npo?.stripe_account_id).toBe("acct_only");
      expect(await db.select().from(banking_apps)).toEqual([]);
      expect(wise.v2_account).not.toHaveBeenCalled();
      expect(enqueued.map((m) => m.id)).toEqual(["reg-updated"]);
      expect((await reg_get(RID))?.status_approved_npo_id).toBe(npo?.id);
    });

    test("reads the account's readiness from stripe onto the new npo", async () => {
      await stripe_only();
      accounts.retrieve.mockResolvedValue({
        charges_enabled: true,
        payouts_enabled: true,
        details_submitted: true,
        requirements: { currently_due: [] },
      });

      await verdict("approved");

      expect(accounts.retrieve).toHaveBeenCalledWith("acct_only");
      const [npo] = await test_db.current!.db.select().from(npos);
      expect(npo).toMatchObject({
        stripe_charges_enabled: true,
        stripe_payouts_enabled: true,
        stripe_details_submitted: true,
        stripe_synced_at: expect.any(String),
      });
    });

    test("approves when stripe can't be read, leaving the mirror for later", async () => {
      await stripe_only();
      const down = new Stripe.errors.StripeAPIError({ message: "stripe down" });
      accounts.retrieve.mockRejectedValue(down);

      const res = await verdict("approved");

      expect(res.status).toBe(302);
      expect((await reg_get(RID))?.status).toBe("03");
      expect(reg_updates()).toHaveLength(1);
      const [npo] = await test_db.current!.db.select().from(npos);
      expect(npo?.stripe_synced_at).toBeNull();
      expect(report_error).toHaveBeenCalledWith(down);
    });

    describe("whose account was disconnected in review", () => {
      // what `reg_stripe_deauthorize` leaves on a review row
      const disconnected = async () => {
        await stripe_only();
        await test_db.current!.db.update(registrations).set({
          o_stripe_account_id: null,
        });
      };

      test("refuses approval, saying why", async () => {
        await disconnected();

        const res = await verdict("approved");

        expect(res.status).toBe(400);
        expect(await res.text()).toMatch(/stripe account was disconnected/i);
        expect((await reg_get(RID))?.status).toBe("02");
        expect(await test_db.current!.db.select().from(npos)).toEqual([]);
      });

      test("is rejected, and the applicant mailed", async () => {
        await disconnected();

        const res = await verdict("rejected", "stripe disconnected");

        expect(res.status).toBe(302);
        expect((await reg_get(RID))?.status).toBe("04");
        expect(reg_updates()).toHaveLength(1);
      });
    });

    test("is refused while routing is off", async () => {
      routing.on = false;
      await stripe_only();

      const res = await verdict("approved");

      expect(res.status).toBe(400);
      expect((await reg_get(RID))?.status).toBe("02");
      expect(await test_db.current!.db.select().from(npos)).toEqual([]);
    });

    test("is rejected while routing is off", async () => {
      routing.on = false;
      await stripe_only();

      const res = await verdict("rejected", "docs incomplete");

      expect(res.status).toBe(302);
      expect((await reg_get(RID))?.status).toBe("04");
      expect(reg_updates()).toHaveLength(1);
    });

    test("approved, is announced again after routing goes off", async () => {
      await stripe_only();
      await verdict("approved");
      enqueued.length = 0;
      routing.on = false;

      const res = await verdict("approved");

      expect(res.status).toBe(302);
      expect(reg_updates()).toHaveLength(1);
    });
  });

  // hosted sites are not part of acceptance: with hosting configured, the
  // nonprofit gets no site, and its bank notice and acceptance mail still go
  test("hosting on: approval reserves no site and schedules nothing", async () => {
    hosting.on = true;

    const res = await verdict("approved");

    expect(res.status).toBe(302);
    expect(scheduled).toEqual([]);
    expect(await test_db.current!.db.select().from(hosted_sites)).toEqual([]);
    expect(enqueued.map((m) => m.id)).toEqual(["banking-new", "reg-updated"]);
    expect(reg_updates()).toHaveLength(1);
  });

  // a stale prompt pressed long after: the same keys would mail again
  test("a repeat after the dedupe window succeeds and enqueues nothing", async () => {
    await verdict("approved");
    await age_past_dedupe();
    enqueued.length = 0;

    const res = await verdict("approved");

    expect(res.status).toBe(302);
    expect(enqueued).toHaveLength(0);
  });

  // a verdict the row does not carry is a conflict, not a retry
  test("refuses to approve a rejected application with 409", async () => {
    await verdict("rejected");
    enqueued.length = 0;

    const res = await verdict("approved");

    expect(res.status).toBe(409);
    expect(wise.v2_account).not.toHaveBeenCalled();
    expect(await test_db.current!.db.select().from(npos)).toHaveLength(0);
    expect(enqueued).toHaveLength(0);
  });

  test("a bank account already filed by another nonprofit creates no npo", async () => {
    const db = test_db.current!.db;
    const [other] = await db
      .insert(npos)
      .values({
        registration_number: "EIN-OTHER",
        name: "Other",
        endow_designation: "Charity",
        overview_pt: "[]",
        hq_country: "United States",
      })
      .returning();
    await db
      .insert(banking_apps)
      .values({ id: IN_REVIEW.o_bank_id, npo_id: other!.id });

    const res = (await verdict("approved").catch((e) => e)) as Response;
    expect(res.status).toBe(409);
    expect(await res.text()).toMatch(/already registered/);

    expect(await db.select().from(npos)).toHaveLength(1);
    expect((await reg_get(RID))?.status).toBe("02");
    expect(
      await db
        .select()
        .from(npo_status_audit)
        .where(eq(npo_status_audit.source, "platform:application-approve"))
    ).toEqual([]);
  });

  test("records initial npo status audit rows with reviewer email on approval", async () => {
    const res = await verdict("approved", "no", "reviewer@better.giving");
    expect(res.status).toBe(302);

    const reg = await reg_get(RID);
    const npo_id = reg!.status_approved_npo_id!;
    const rows = await test_db
      .current!.db.select()
      .from(npo_status_audit)
      .where(eq(npo_status_audit.npo_id, npo_id))
      .orderBy(asc(npo_status_audit.id));

    expect(rows).toHaveLength(2);
    expect(
      rows.map((r) => ({
        field: r.field,
        old_value: r.old_value,
        new_value: r.new_value,
        actor: r.actor,
        source: r.source,
      }))
    ).toEqual([
      {
        field: "active",
        old_value: null,
        new_value: true,
        actor: "reviewer@better.giving",
        source: "platform:application-approve",
      },
      {
        field: "published",
        old_value: null,
        new_value: false,
        actor: "reviewer@better.giving",
        source: "platform:application-approve",
      },
    ]);
  });

  describe("a stripe account held elsewhere", () => {
    const ACCT = "acct_dup";
    const other_npo = () =>
      test_db
        .current!.db.insert(npos)
        .values({
          registration_number: "EIN-OTHER",
          name: "Other",
          endow_designation: "Charity",
          overview_pt: "[]",
          hq_country: "United States",
          stripe_account_id: ACCT,
        })
        .returning();

    /** refused whole: nothing of the approval is written or announced */
    const refused = async (res: Response) => {
      const db = test_db.current!.db;
      expect(res.status).toBe(409);
      expect(await res.text()).toMatch(
        `stripe account ${ACCT} is already linked to another nonprofit`
      );
      expect((await reg_get(RID))?.status).toBe("02");
      expect(await db.select().from(npos)).toHaveLength(1);
      expect(await db.select().from(banking_apps)).toHaveLength(0);
      expect(await db.select().from(user_npo_memberships)).toHaveLength(0);
      expect(enqueued).toHaveLength(0);
    };

    beforeEach(async () => {
      await test_db
        .current!.db.update(registrations)
        .set({ o_stripe_account_id: ACCT });
    });

    // a duplicate no claim's lock stopped: written before claims took it
    test("by an npo refuses the approval with 409", async () => {
      await other_npo();

      await refused(await verdict("approved"));
    });

    // the npo commits between the route's read and the approval's transaction,
    // here during the bank lookup that sits between them
    test("by an npo that claimed it mid-approval refuses with 409", async () => {
      vi.mocked(wise.v2_account).mockImplementationOnce(async () => {
        await other_npo();
        return {
          longAccountSummary: "Test Bank ***1234",
        } as Awaited<ReturnType<typeof wise.v2_account>>;
      });

      await refused(await verdict("approved"));
    });

    // the pending one would hit the npo's unique key at its own approval
    test("by another pending registration refuses with 409", async () => {
      const db = test_db.current!.db;
      await db.insert(registrations).values({
        ...IN_REVIEW,
        id: crypto.randomUUID(),
        status: "01",
        o_stripe_account_id: ACCT,
      });

      const res = await verdict("approved");

      expect(res.status).toBe(409);
      expect((await reg_get(RID))?.status).toBe("02");
      expect(await db.select().from(npos)).toHaveLength(0);
    });

    // the second finds the first's npo holding the account: a repeat, not a
    // holder elsewhere
    test("two approvals at once with an account create one npo", async () => {
      const statuses = await Promise.all([
        verdict("approved"),
        verdict("approved"),
      ]).then((rs) => rs.map((r) => r.status));

      expect(statuses).toEqual([302, 302]);
      const all = await test_db.current!.db.select().from(npos);
      expect(all.map((n) => n.stripe_account_id)).toEqual([ACCT]);
      expect(dedupe_keys("reg-updated").size).toBe(1);
    });
  });

  // both pass the route's read of "02"; the claim at the top of the transaction
  // stops the loser before its npo insert, so there is nothing to roll back.
  test("two approvals at once create one npo", async () => {
    const statuses = await Promise.all([
      verdict("approved"),
      verdict("approved"),
    ]).then((rs) => rs.map((r) => r.status));

    expect(wise.v2_account).toHaveBeenCalledTimes(2);
    expect(statuses).toEqual([302, 302]);
    expect(await test_db.current!.db.select().from(npos)).toHaveLength(1);
    expect(await test_db.current!.db.select().from(banking_apps)).toHaveLength(
      1
    );
    // the loser announces the winner's approval: qstash takes each once
    expect(dedupe_keys("banking-new").size).toBe(1);
    expect(dedupe_keys("reg-updated").size).toBe(1);
  });
});

describe("approve, with the org slug", () => {
  /** one nonprofit with `slug` other than any seeded elsewhere, the
   * application approved onto it, its registrant a member, and the approval
   * announced once */
  const approved_with = async (slug: string | null) => {
    const db = test_db.current!.db;
    const reg = await reg_get(RID);
    expect(reg?.status).toBe("03");
    const [npo] = await db
      .select()
      .from(npos)
      .where(eq(npos.registration_number, IN_REVIEW.o_ein));
    expect(npo?.id).toBe(reg?.status_approved_npo_id);
    expect(npo?.slug).toBe(slug);
    expect(await db.select().from(user_npo_memberships)).toMatchObject([
      { npo_id: npo?.id, user_id: "u-1" },
    ]);
    expect(dedupe_keys("reg-updated").size).toBe(1);
    expect(reg_updates()[0]?.payload).toMatchObject({
      id: RID,
      status: "03",
      status_approved_npo_id: npo?.id,
    });
  };

  const set_slug = (o_slug: string) =>
    test_db.current!.db.update(registrations).set({ o_slug });

  test("stores the application's slug on the nonprofit", async () => {
    await set_slug("harbor-light");

    const res = await verdict("approved");

    expect(res.status).toBe(302);
    await approved_with("harbor-light");
  });

  // the schema allows mixed case; approval copies the stored slug untouched
  test("stores a mixed-case slug on the nonprofit as the application holds it", async () => {
    await set_slug("Harbor-Light");

    const res = await verdict("approved");

    expect(res.status).toBe(302);
    await approved_with("Harbor-Light");
  });

  test("approves an application without a slug into a nonprofit without one", async () => {
    const res = await verdict("approved");

    expect(res.status).toBe(302);
    await approved_with(null);
  });

  const other_npo = (slug: string) =>
    test_db.current!.db.insert(npos).values({
      registration_number: "EIN-OTHER",
      name: "Other",
      endow_designation: "Charity",
      overview_pt: "[]",
      hq_country: "United States",
      slug,
    });

  test("approves without the slug when a nonprofit took it first, in another case", async () => {
    await set_slug("Harbor-Light");
    await other_npo("harbor-light");

    const res = await verdict("approved");

    expect(res.status).toBe(302);
    await approved_with(null);
  });

  test("approves without the slug when a nonprofit takes it mid-approval", async () => {
    await set_slug("harbor-light");
    vi.mocked(wise.v2_account).mockImplementationOnce(async () => {
      await other_npo("harbor-light");
      return {
        longAccountSummary: "Test Bank ***1234",
      } as Awaited<ReturnType<typeof wise.v2_account>>;
    });

    const res = await verdict("approved");

    expect(res.status).toBe(302);
    await approved_with(null);
    expect(await test_db.current!.db.select().from(banking_apps)).toHaveLength(
      1
    );
  });

  test.each(["admin", "pricing", "harbor light", "1234"])(
    "approves without a stored slug that no longer passes: %s",
    async (slug) => {
      await set_slug(slug);

      const res = await verdict("approved");

      expect(res.status).toBe(302);
      await approved_with(null);
    }
  );

  test("a repeat approval creates nothing more", async () => {
    await set_slug("harbor-light");
    await verdict("approved");

    const res = await verdict("approved");

    expect(res.status).toBe(302);
    expect(await test_db.current!.db.select().from(npos)).toHaveLength(1);
    await approved_with("harbor-light");
  });
});

describe("reject", () => {
  const STRIPE_LINE =
    "Your Stripe account is still connected to this application. If you're not reapplying, you can disconnect Better Giving from your Stripe dashboard.";
  // every rejected application is editable, so every applicant resubmits
  const RESUBMIT_LINE =
    "You can rectify these issues and resubmit this application. If you have any questions at all, just get in touch at";
  /** the rejection mail as the applicant reads it */
  const mailed_text = async () => {
    await handle_reg_updated(reg_updates()[0].payload as any);
    const { node } = send_email.mock.calls[0][0] as unknown as {
      node: ReactNode;
    };
    return (await render(node, { plainText: true })).replace(/\s+/g, " ");
  };

  test("tells an applicant whose stripe account stays connected how to disconnect it", async () => {
    await test_db
      .current!.db.update(registrations)
      .set({ o_stripe_account_id: "acct_kept" });

    await verdict("rejected", "docs incomplete");

    const text = await mailed_text();
    expect(text).toContain("docs incomplete");
    expect(text).toContain(STRIPE_LINE);
    expect(text).toContain(RESUBMIT_LINE);
    expect(text.match(/resubmit/gi)).toHaveLength(1);
    expect(text).not.toContain("new application");
  });

  test("says nothing of stripe to an applicant who never connected it", async () => {
    await verdict("rejected", "docs incomplete");

    const text = await mailed_text();
    expect(text).not.toMatch(/stripe/i);
    expect(text).toContain(RESUBMIT_LINE);
    expect(text).not.toContain("new application");
  });

  test("a retry after the enqueue threw succeeds and enqueues", async () => {
    vi.mocked(enqueue).mockRejectedValueOnce(new Error("qstash down"));
    await expect(verdict("rejected")).rejects.toThrow("qstash down");

    const res = await verdict("rejected");

    expect(res.status).toBe(302);
    expect(reg_updates().map((m) => m.payload)).toEqual([
      expect.objectContaining({ id: RID, status: "04" }),
    ]);
    await handle_reg_updated(reg_updates()[0].payload as any);
    expect(send_email.mock.calls[0][0].to).toEqual([EMAIL]);
  });

  test("a repeat after the dedupe window succeeds and enqueues nothing", async () => {
    await verdict("rejected");
    await age_past_dedupe();
    enqueued.length = 0;

    const res = await verdict("rejected");

    expect(res.status).toBe(302);
    expect(enqueued).toHaveLength(0);
  });

  // the applicant would be told the first reason while the admin saw theirs
  // accepted
  test("refuses a re-rejection with another reason with 409", async () => {
    await verdict("rejected", "missing docs");
    enqueued.length = 0;

    const res = await verdict("rejected", "wrong country");

    expect(res.status).toBe(409);
    expect((await reg_get(RID))?.status_rejected_reason).toBe("missing docs");
    expect(enqueued).toHaveLength(0);
  });

  test("refuses to reject an approved application with 409", async () => {
    await verdict("approved");
    enqueued.length = 0;

    const res = await verdict("rejected");

    expect(res.status).toBe(409);
    expect((await reg_get(RID))?.status).toBe("03");
    expect(enqueued).toHaveLength(0);
  });

  test("two rejections at once are announced under one dedupe key", async () => {
    // every write stamps its own millisecond, as two real presses do: a second
    // committed write would carry a second updated_at, so a second key
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-09-01") });
    test_db.before_update = () => vi.setSystemTime(Date.now() + 1);

    const statuses = await Promise.all([
      verdict("rejected"),
      verdict("rejected"),
    ]).then((rs) => rs.map((r) => r.status));

    expect(statuses).toEqual([302, 302]);
    expect(reg_updates()[0].payload).toMatchObject({ status: "04" });
    expect(dedupe_keys("reg-updated").size).toBe(1);
  });

  describe("a fiscal sponsorship", () => {
    const packet = {
      o_fsa_signing_url: "https://s/sign",
      o_fsa_doc_eid: "doc",
      o_fsa_template_eid: "us",
    };

    test("takes back an agreement that was sent and not signed", async () => {
      await test_db.current!.db.update(registrations).set({
        ...project,
        ...packet,
        o_w9_weld_eid: "weld",
        o_fsa_signed_doc_url: null,
      });

      expect((await verdict("rejected")).status).toBe(302);

      expect(await reg_get(RID)).toMatchObject({
        status: "04",
        fsa_released_at: null,
        o_w9_weld_eid: null,
        o_fsa_signing_url: null,
        o_fsa_doc_eid: null,
        o_fsa_template_eid: null,
        // a W-9 already signed is still theirs
        o_w9_doc_eid: project.o_w9_doc_eid,
      });
    });

    test("keeps an agreement already signed, and asks for review again", async () => {
      await test_db
        .current!.db.update(registrations)
        .set({ ...project, ...packet });

      expect((await verdict("rejected")).status).toBe(302);

      expect(await reg_get(RID)).toMatchObject({
        status: "04",
        fsa_released_at: null,
        ...packet,
        o_fsa_signed_doc_url: project.o_fsa_signed_doc_url,
      });
    });
  });
});
