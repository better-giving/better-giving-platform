import { eq, sql } from "drizzle-orm";
import { render } from "react-email";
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
import { seed_npo, seed_user } from "#/__tests__/fixtures/funds";
import { HostingError } from "$/hosting/client";
import { FakeHosting } from "$/hosting/fake";
import { site_host as host_of } from "$/hosting/label";
import { send_welcome } from "$/hosting/provision";
import { get_site, reserve_site, update_site } from "$/hosting/registry";
import type { DbOrTx } from "$/pg/queries/helpers";
import { user } from "$/pg/schema/auth";
import { hosted_sites } from "$/pg/schema/hosted-sites";
import { npos } from "$/pg/schema/npo";
import {
  partner_keys,
  partner_tenants,
  partner_webhook_endpoints,
} from "$/pg/schema/partner";
import { registrations } from "$/pg/schema/registration";
import { user_npo_memberships } from "$/pg/schema/user";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
vi.mock("$/pg/db", () => ({
  db: new Proxy({} as any, {
    get(_, prop) {
      return (test_db.current!.db as any)[prop];
    },
  }),
}));
const report_error = vi.hoisted(() => vi.fn());
vi.mock("#/errors/report", () => ({ report_error }));
const send_email_or_throw = vi.hoisted(() =>
  vi.fn(async (_m: { node: unknown; subject: string; to: string[] }) => {})
);
vi.mock("$/email", async (orig) => ({
  ...(await orig<typeof import("$/email")>()),
  send_email_or_throw,
}));
// a valid delivery stands in for qstash's signature; without it the real
// check runs, so the 401 cases stay real
const signed = vi.hoisted(() => ({ ok: false }));
vi.mock("$/kit/queue", async (orig) => {
  const real = await orig<typeof import("$/kit/queue")>();
  return {
    ...real,
    verify_qstash: (request: Request) =>
      signed.ok ? request.text() : real.verify_qstash(request),
  };
});
// the client the route's handler reads when it runs
const site_host = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("$/hosting/client", async (orig) => ({
  ...(await orig<typeof import("$/hosting/client")>()),
  hosting_client: () => site_host.client,
}));
// the signed test of the site's event endpoint is answered 204
vi.mock("$/partner/webhook-deliveries", async (orig) => ({
  ...(await orig<typeof import("$/partner/webhook-deliveries")>()),
  send_test: vi.fn(async () => ({ status: 204, reason: null, excerpt: "" })),
}));

import { send_test } from "$/partner/webhook-deliveries";
import { create_test_db } from "$/pg/test-utils/pglite";
import { handle_hosted_site_provision } from "./handle-hosted-site-provision";
import { action } from "./route";

const as_db = (x: unknown) => x as DbOrTx;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

const db = () => test_db.current!.db as never;

beforeEach(async () => {
  const d = test_db.current!.db;
  await d.delete(hosted_sites);
  await d.delete(partner_webhook_endpoints);
  await d.delete(partner_keys);
  await d.delete(partner_tenants);
  await d.delete(user_npo_memberships);
  await d.delete(registrations);
  await d.delete(npos);
  await d.delete(user);
  report_error.mockClear();
  send_email_or_throw.mockReset();
  vi.spyOn(console, "info").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

const NOT_LAST = { last: false };

/** the queue's retry answer: a thrown Response, which error reporting skips */
const retried = async (run: Promise<unknown>) => {
  const thrown = await run.then(
    () => null,
    (e: unknown) => e
  );
  expect(thrown).toBeInstanceOf(Response);
  const res = thrown as Response;
  expect(res.status).toBe(503);
  return { text: await res.text() };
};

let n = 0;
async function approved_npo(with_member = true) {
  const d = test_db.current!.db;
  const npo = (await seed_npo(d, {
    slug: `hope-water-${++n}`,
    name: "Hope Water",
    registration_number: `EIN-QH${n}`,
    url: "https://hope.example",
  }))!;
  if (with_member) {
    const u = (await seed_user(d, `admin-${n}@hope.test`))!;
    await d
      .insert(user_npo_memberships)
      .values({ user_id: u.id, npo_id: npo.id });
  }
  return Number(npo.id);
}

const retryable = () =>
  new HostingError({
    status: 503,
    retryable: true,
    code: "unavailable",
    message: "hosting unavailable",
  });
const final = () =>
  new HostingError({
    status: 422,
    retryable: false,
    code: "label_reserved",
    message: "that label is reserved",
  });

describe("handle_hosted_site_provision", () => {
  test("success: one tenant created and the site live and ready", async () => {
    const npo_id = await approved_npo();
    const hosting = new FakeHosting();

    await handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting);

    const site = (await get_site(db(), npo_id))!;
    expect(site.state).toBe("live");
    expect(site.ready_at).not.toBeNull();
    expect(hosting.tenants.size).toBe(1);
  });

  test("a duplicate delivery creates one tenant", async () => {
    const npo_id = await approved_npo();
    const hosting = new FakeHosting();

    await handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting);
    await handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting);

    expect(hosting.tenants.size).toBe(1);
    expect(hosting.count("put_tenant")).toBe(1);
  });

  test("a retryable hosting failure throws so the queue retries, then the retry completes", async () => {
    const npo_id = await approved_npo();
    const hosting = new FakeHosting();
    hosting.fail_next_on("put_tenant", retryable);

    const out = await retried(
      handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting)
    );
    expect(out.text).toMatch(/not ready: hosting unavailable/);
    expect(report_error).not.toHaveBeenCalled();
    expect((await get_site(db(), npo_id))!.state).toBe("creating");

    // the queue's backoff outlasts the attempt's lease
    await test_db
      .current!.db.update(hosted_sites)
      .set({ updated_at: sql`now() - interval '10 minutes'` })
      .where(eq(hosted_sites.npo_id, npo_id));
    await handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting);
    expect(hosting.tenants.size).toBe(1);
  });

  test("a final failure leaves the row failed with its error and acks", async () => {
    const npo_id = await approved_npo();
    const hosting = new FakeHosting();
    hosting.fail_next_on("put_tenant", final);

    await handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting);

    const site = (await get_site(db(), npo_id))!;
    expect(site.state).toBe("failed");
    expect(site.last_error).toMatch(/reserved/);
    expect(report_error).toHaveBeenCalledOnce();
  });

  test("the last attempt of a retryable failure reports instead of throwing", async () => {
    const npo_id = await approved_npo();
    const hosting = new FakeHosting();
    hosting.fail_next_on("put_tenant", retryable);

    await handle_hosted_site_provision(
      db(),
      { npo_id },
      { last: true },
      hosting
    );

    expect(report_error).toHaveBeenCalledOnce();
    expect(report_error.mock.calls[0][0].message).toMatch(
      /hosting unavailable/
    );
  });

  test("a tenant still creating throws for a retry, and the retry finds it live", async () => {
    const npo_id = await approved_npo();
    const hosting = new FakeHosting();
    hosting.create_state = "creating";

    const out = await retried(
      handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting)
    );
    expect(out.text).toMatch(/tenant still creating/);
    expect(report_error).not.toHaveBeenCalled();

    for (const t of hosting.tenants.values()) t.state = "live";
    await handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting);

    const site = (await get_site(db(), npo_id))!;
    expect(site.state).toBe("live");
    expect(site.ready_at).not.toBeNull();
    expect(hosting.tenants.size).toBe(1);
  });

  test("the last attempt of a tenant still creating reports it with the npo id", async () => {
    const npo_id = await approved_npo();
    const hosting = new FakeHosting();
    hosting.create_state = "creating";

    await handle_hosted_site_provision(
      db(),
      { npo_id },
      { last: true },
      hosting
    );

    expect(report_error).toHaveBeenCalledOnce();
    expect(report_error.mock.calls[0][0].message).toMatch(/still creating/);
    expect(report_error.mock.calls[0][1]).toMatchObject({ npo_id });
  });

  test("a live site whose event endpoint is not ready throws for a retry", async () => {
    const npo_id = await approved_npo();
    const hosting = new FakeHosting();
    vi.mocked(send_test).mockResolvedValueOnce({
      status: 500,
      reason: null,
      excerpt: "",
    } as never);

    const out = await retried(
      handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting)
    );
    expect(out.text).toMatch(/event endpoint test was not answered 204/);
    expect(report_error).not.toHaveBeenCalled();
  });

  test("the last attempt of a live site whose event endpoint is pending reports once and acks", async () => {
    const npo_id = await approved_npo();
    const hosting = new FakeHosting();
    vi.mocked(send_test).mockResolvedValueOnce({
      status: 500,
      reason: null,
      excerpt: "",
    } as never);

    await handle_hosted_site_provision(
      db(),
      { npo_id },
      { last: true },
      hosting
    );

    expect(report_error).toHaveBeenCalledOnce();
    expect(report_error.mock.calls[0][0].message).toMatch(
      /event endpoint test was not answered 204/
    );
    expect(report_error.mock.calls[0][1]).toMatchObject({ npo_id });
  });

  test("an error that is not hosting's is thrown, not reported or acked", async () => {
    const npo_id = await approved_npo();
    const hosting = new FakeHosting();
    hosting.fail_next_on("get_tenant", () => new Error("db connection lost"));

    await expect(
      handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting)
    ).rejects.toThrow(/db connection lost/);
    expect(report_error).not.toHaveBeenCalled();
  });

  test("hosting off at delivery acks and writes nothing", async () => {
    const npo_id = await approved_npo();

    await handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, null);

    expect(await get_site(db(), npo_id)).toBeNull();
    expect(await test_db.current!.db.select().from(partner_keys)).toEqual([]);
  });

  test("a nonprofit with no members is reported once, acked, and records nothing", async () => {
    const npo_id = await approved_npo(false);
    const hosting = new FakeHosting();

    await handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting);

    expect(report_error).toHaveBeenCalledOnce();
    expect(await get_site(db(), npo_id)).toBeNull();
    expect(hosting.calls).toEqual([]);
  });

  test("a nonprofit that no longer exists is reported once and acked", async () => {
    const hosting = new FakeHosting();

    await handle_hosted_site_provision(
      db(),
      { npo_id: 987654 },
      NOT_LAST,
      hosting
    );

    expect(report_error).toHaveBeenCalledOnce();
    expect(
      await test_db
        .current!.db.select()
        .from(hosted_sites)
        .where(eq(hosted_sites.npo_id, 987654))
    ).toEqual([]);
  });
});

describe("the welcome email", () => {
  const APPLICANT = "ada@hope.test";

  /** accepted while hosting is on: its row is made with the acceptance */
  async function accepted_npo() {
    const npo_id = await approved_npo();
    const d = test_db.current!.db;
    await d.insert(registrations).values({
      id: crypto.randomUUID(),
      r_id: APPLICANT,
      r_first_name: "Ada",
      status: "03",
      status_approved_npo_id: npo_id,
    });
    const [npo] = await d.select().from(npos).where(eq(npos.id, npo_id));
    await reserve_site(
      as_db(d),
      { npo_id, name: npo!.name, slug: npo!.slug },
      { from_application: true }
    );
    return npo_id;
  }

  test("goes to the applicant once the site is ready, with its address", async () => {
    const npo_id = await accepted_npo();

    await handle_hosted_site_provision(
      db(),
      { npo_id },
      NOT_LAST,
      new FakeHosting()
    );

    expect(send_email_or_throw).toHaveBeenCalledOnce();
    const { node, subject, to } = send_email_or_throw.mock.calls[0]![0];
    expect(to).toEqual([APPLICANT]);
    expect(subject).toMatch(/your site is live/i);
    const site = (await get_site(db(), npo_id))!;
    const text = await render(node as never, { plainText: true });
    expect(text).toContain(host_of(site.label));
    expect(site.welcomed_at).not.toBeNull();
  });

  test("withholds a retry while the site is being repaired", async () => {
    const npo_id = await accepted_npo();
    send_email_or_throw.mockRejectedValueOnce(new Error("mail unavailable"));
    await expect(
      handle_hosted_site_provision(
        db(),
        { npo_id },
        NOT_LAST,
        new FakeHosting()
      )
    ).rejects.toThrow("mail unavailable");
    await update_site(db(), npo_id, { ready_at: null });

    await send_welcome(db(), npo_id);

    expect(send_email_or_throw).toHaveBeenCalledOnce();
    expect((await get_site(db(), npo_id))!.welcomed_at).toBeNull();
  });

  test("a repeat delivery sends no second one", async () => {
    const npo_id = await accepted_npo();
    const hosting = new FakeHosting();

    await handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting);
    await handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting);

    expect(send_email_or_throw).toHaveBeenCalledOnce();
  });

  test("a refused send is thrown for the queue, and the retry sends it", async () => {
    const npo_id = await accepted_npo();
    const hosting = new FakeHosting();
    send_email_or_throw.mockRejectedValueOnce(new Error("resend down"));

    await expect(
      handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting)
    ).rejects.toThrow("resend down");
    await handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting);

    expect(send_email_or_throw).toHaveBeenCalledTimes(2);
    expect((await get_site(db(), npo_id))!.welcomed_at).not.toBeNull();
  });

  test("waits while the site is not ready", async () => {
    const npo_id = await accepted_npo();
    vi.mocked(send_test).mockResolvedValueOnce({
      status: 500,
      reason: null,
      excerpt: "",
    } as never);

    await retried(
      handle_hosted_site_provision(
        db(),
        { npo_id },
        NOT_LAST,
        new FakeHosting()
      )
    );

    expect(send_email_or_throw).not.toHaveBeenCalled();
  });

  // a nonprofit already on the platform was accepted, and told so, long ago
  test("is not sent for a site made for a nonprofit accepted earlier", async () => {
    const npo_id = await approved_npo();

    await handle_hosted_site_provision(
      db(),
      { npo_id },
      NOT_LAST,
      new FakeHosting()
    );

    expect((await get_site(db(), npo_id))!.ready_at).not.toBeNull();
    expect(send_email_or_throw).not.toHaveBeenCalled();
  });

  // it would wait on a site nobody is building
  test("hosting off at delivery is reported for a nonprofit held for its site", async () => {
    const npo_id = await accepted_npo();

    await handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, null);

    expect(report_error).toHaveBeenCalledOnce();
    expect(send_email_or_throw).not.toHaveBeenCalled();
  });
});

describe("the queue route", () => {
  afterEach(() => {
    signed.ok = false;
    site_host.client = null;
  });

  const post = (
    headers: Record<string, string>,
    npo_id = 1
  ): Promise<Response> =>
    (action as (a: never) => Promise<Response>)({
      request: new Request(
        "http://localhost/api/q-handler/hosted-site-provision",
        { method: "POST", body: JSON.stringify({ npo_id }), headers }
      ),
      params: { event: "hosted-site-provision" },
      context: {},
    } as never);

  test("a missing signature is refused with 401", async () => {
    const res = await post({}).catch((r) => r);
    expect(res).toBeInstanceOf(Response);
    expect(res.status).toBe(401);
  });

  test("a bad signature is refused with 401 and provisions nothing", async () => {
    const res = await post({ "upstash-signature": "not.a.jwt" }).catch(
      (r) => r
    );
    expect(res).toBeInstanceOf(Response);
    expect(res.status).toBe(401);
  });

  test("a bad signature provisions nothing, though hosting is on and the nonprofit is real", async () => {
    const npo_id = await approved_npo();
    const hosting = new FakeHosting();
    site_host.client = hosting;

    await post({ "upstash-signature": "not.a.jwt" }, npo_id).catch((r) => r);

    expect(hosting.calls).toEqual([]);
    expect(await get_site(db(), npo_id)).toBeNull();
  });

  test("a signed delivery provisions the site and answers 200", async () => {
    const npo_id = await approved_npo();
    const hosting = new FakeHosting();
    site_host.client = hosting;
    signed.ok = true;

    const res = await post({ "upstash-retried": "0" }, npo_id);

    expect(res.status).toBe(200);
    expect(hosting.tenants.size).toBe(1);
  });

  test("an early retry throws, and the last one (upstash-retried 4) reports and answers 200", async () => {
    const npo_id = await approved_npo();
    const hosting = new FakeHosting();
    site_host.client = hosting;
    signed.ok = true;
    hosting.fail_next_on("put_tenant", retryable);

    const out = await retried(post({ "upstash-retried": "3" }, npo_id));
    expect(out.text).toMatch(/not ready/);
    expect(report_error).not.toHaveBeenCalled();

    await test_db
      .current!.db.update(hosted_sites)
      .set({ updated_at: sql`now() - interval '10 minutes'` })
      .where(eq(hosted_sites.npo_id, npo_id));
    hosting.fail_next_on("put_tenant", retryable);
    const res = await post({ "upstash-retried": "4" }, npo_id);

    expect(res.status).toBe(200);
    expect(report_error).toHaveBeenCalledOnce();
  });
});
