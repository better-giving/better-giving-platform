import { beforeEach, describe, expect, it, vi } from "vitest";
import { doc_args } from "$/__tests__/fixtures/route-args";

const reg_get = vi.hoisted(() => vi.fn());
const wise = vi.hoisted(() => ({ v2_account: vi.fn() }));

vi.mock("$/pg/queries/registration", () => ({
  reg_get,
  reg_update_from: vi.fn(),
}));
vi.mock("$/pg/db", () => ({ db: {} }));
vi.mock("$/kit/wise", () => ({ wise }));
vi.mock("$/kit/queue", () => ({ enqueue: vi.fn(), in_dedupe_window: vi.fn() }));
vi.mock("@/errors/report", () => ({
  report_degraded: () => {},
  report_degraded_null: () => null,
}));
vi.mock("#/.server/auth", async () =>
  (await import("$/auth/test-utils")).make_auth_mock()
);
vi.mock("./npo-new", () => ({ npo_new: vi.fn(), announce_approval: vi.fn() }));
const routing = vi.hoisted(() => ({ on: true }));
const templates = vi.hoisted(() => ({
  fsa_template_id: "international",
  fsa_2026_template_id: "us" as string | undefined,
}));
vi.mock("$/env", () => ({
  anvil: templates,
  stripe: {
    get connect_routing() {
      return routing.on;
    },
  },
}));

import { loader } from "./route";

const REG_ID = "e0000000-0000-4000-8000-0000000000a1";
const DETAIL = `/platform/applications/${REG_ID}`;

const call = (verdict: string) => {
  const request = new Request(`http://x${DETAIL}/${verdict}`);
  return (loader as any)({
    ...doc_args(request),
    params: { id: REG_ID, verdict },
  });
};

/** the thrown or returned redirect's target, or null when the prompt renders */
const redirected_to = async (verdict: string) => {
  const r: unknown = await call(verdict).catch((e: unknown) => e);
  if (!(r instanceof Response)) return null;
  expect(r.status).toBe(302);
  return r.headers.get("location");
};

const reg = (o: Record<string, unknown>) => ({
  id: REG_ID,
  status: "02",
  o_name: "Test NPO",
  o_bank_id: "777",
  ...o,
});

beforeEach(() => {
  reg_get.mockReset();
  wise.v2_account.mockReset();
  wise.v2_account.mockResolvedValue({ id: 777, currency: "USD" });
  routing.on = true;
  templates.fsa_2026_template_id = "us";
});

it("keeps a direct send prompt off ordinary and incomplete drafts", async () => {
  reg_get.mockResolvedValue(reg({ status: "01" }));
  expect(await redirected_to("send-fsa")).toBe(DETAIL);
  reg_get.mockResolvedValue(
    reg({
      status: "01",
      o_type: "us-model-c",
    })
  );
  expect(await redirected_to("send-fsa")).toBe(DETAIL);
  expect(await redirected_to("approved")).toBe(DETAIL);
});

/** a path b application in review, waiting on staff to send its agreement */
const AWAITING_REVIEW = {
  r_first_name: "Jane",
  r_last_name: "Doe",
  r_org_role: "ceo",
  rm: "search-engines",
  o_website: "https://example.org",
  o_hq_country: "United States",
  o_designation: "Charity",
  o_type: "us-model-c",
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
      email: "jane@test.com",
      role: "Chair",
      id_doc: "https://s/id.pdf",
    },
  ],
  o_budget_amount: 500,
  o_payout_holder_type: "grantee",
};

it.each<[string, string | undefined, boolean]>([
  ["ready once the U.S. template is configured", "us", true],
  ["not ready while the U.S. template is missing", undefined, false],
])(
  "tells the send prompt the agreement is %s",
  async (_, template, template_ready) => {
    templates.fsa_2026_template_id = template;
    reg_get.mockResolvedValue(reg(AWAITING_REVIEW));

    expect(await call("send-fsa")).toEqual({ template_ready });
  }
);

it("opens each document's send prompt until it is signed, and the approve prompt after both are", async () => {
  const opens = async (o: Record<string, unknown>) => {
    reg_get.mockResolvedValue(reg({ ...AWAITING_REVIEW, ...o }));
    const verdicts = ["send-w9", "send-fsa", "approved"];
    const targets = await Promise.all(verdicts.map(redirected_to));
    return verdicts.filter((_, i) => targets[i] === null);
  };
  const w9 = { o_w9_doc_eid: "w9" };
  const fsa = { o_fsa_signed_doc_url: "https://s/signed" };

  expect(await opens({})).toEqual(["send-w9", "send-fsa"]);
  expect(await opens(w9)).toEqual(["send-fsa"]);
  expect(await opens(fsa)).toEqual(["send-w9"]);
  expect(await opens({ ...w9, ...fsa })).toEqual(["approved"]);
});

it.each([
  ["501c3", ["send-w9", "send-fsa"]],
  ["us-npo-no-irs-letter", ["send-w9"]],
  ["other", ["send-w9"]],
])(
  "keeps %s off the prompts of documents it doesn't sign",
  async (o_type, verdicts) => {
    reg_get.mockResolvedValue(reg({ o_type }));

    for (const v of verdicts) expect(await redirected_to(v)).toBe(DETAIL);
  }
);

describe("the approve prompt opened by URL", () => {
  it("renders for an application in review with bank details", async () => {
    reg_get.mockResolvedValue(reg({}));

    expect(await redirected_to("approved")).toBeNull();
  });

  it.each(["03", "04"])(
    "sends an application already decided (status %s) back to its detail page",
    async (status) => {
      reg_get.mockResolvedValue(reg({ status }));

      expect(await redirected_to("approved")).toBe(DETAIL);
    }
  );

  it("sends an application with no bank account on file back to its detail page", async () => {
    reg_get.mockResolvedValue(reg({ o_bank_id: null }));

    expect(await redirected_to("approved")).toBe(DETAIL);
  });

  it("renders for a stripe-only application without reading wise", async () => {
    reg_get.mockResolvedValue(
      reg({ o_bank_id: null, o_stripe_account_id: "acct_1" })
    );

    expect(await redirected_to("approved")).toBeNull();
    expect(wise.v2_account).not.toHaveBeenCalled();
  });

  it("sends a stripe-only application back to its detail page while routing is off", async () => {
    routing.on = false;
    reg_get.mockResolvedValue(
      reg({ o_bank_id: null, o_stripe_account_id: "acct_1" })
    );

    expect(await redirected_to("approved")).toBe(DETAIL);
  });

  it("sends an application whose account wise can't return back to its detail page", async () => {
    reg_get.mockResolvedValue(reg({}));
    wise.v2_account.mockRejectedValue(new Error("wise is down"));

    expect(await redirected_to("approved")).toBe(DETAIL);
  });
});

describe("the reject prompt opened by URL", () => {
  it("renders without reading the account, even when wise is down", async () => {
    reg_get.mockResolvedValue(reg({ o_bank_id: null }));
    wise.v2_account.mockRejectedValue(new Error("wise is down"));

    expect(await redirected_to("rejected")).toBeNull();
  });
});
