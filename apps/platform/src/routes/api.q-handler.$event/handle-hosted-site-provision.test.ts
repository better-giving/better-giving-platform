import { eq, sql } from "drizzle-orm";
import { render_text } from "emails/render-text";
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
import { seed_npo, seed_user } from "$/__tests__/fixtures/funds";
import { HostingError, type IInvitation } from "$/hosting/client";
import { FakeHosting } from "$/hosting/fake";
import { site_host as host_of } from "$/hosting/label";
import { send_welcome } from "$/hosting/provision";
import { get_site, reserve_site, update_site } from "$/hosting/registry";
import { seal, unseal } from "$/partner/keys";
import type { DbOrTx } from "$/pg/queries/helpers";
import { user } from "$/pg/schema/auth";
import { hosted_sites } from "$/pg/schema/hosted-sites";
import { npos } from "$/pg/schema/npo";
import {
  partner_keys,
  partner_tenants,
  partner_wallet_host_npos,
  partner_wallet_hosts,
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
  with_db_scope: (_ctx: unknown, fn: () => unknown) => fn(),
}));
const pmd = vi.hoisted(() => ({
  list: vi.fn(async () => ({ data: [], has_more: false })),
  create: vi.fn(async (p: { domain_name: string }) => ({
    id: `pmd_${p.domain_name}`,
    domain_name: p.domain_name,
    enabled: true,
    apple_pay: { status: "active" },
    google_pay: { status: "active" },
    link: { status: "active" },
  })),
  update: vi.fn(async () => ({})),
}));
vi.mock("$/kit/stripe", () => ({
  stripe: { paymentMethodDomains: pmd },
}));
const report_error = vi.hoisted(() => vi.fn());
vi.mock("@/errors/report", () => ({ report_error }));
vi.mock("$/kit/queue-cf", () => ({
  queue_binding: () => ({ send: vi.fn() }),
  dedupe_key: vi.fn(),
  send_envelope: vi.fn(),
}));
const send_email_or_throw = vi.hoisted(() =>
  vi.fn(async (_m: { node: unknown; subject: string; to: string[] }) => {})
);
vi.mock("$/email", async (orig) => ({
  ...(await orig<typeof import("$/email")>()),
  send_email_or_throw,
}));
// the client the handler reads when it runs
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
import { run_queue } from "../../../workers/queue";
import { handle_hosted_site_provision } from "./handle-hosted-site-provision";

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
  await d.delete(partner_wallet_host_npos);
  await d.delete(partner_wallet_hosts);
  await d.delete(hosted_sites);
  await d.delete(partner_webhook_endpoints);
  await d.delete(partner_keys);
  await d.delete(partner_tenants);
  await d.delete(user_npo_memberships);
  await d.delete(registrations);
  await d.delete(npos);
  await d.delete(user);
  report_error.mockClear();
  pmd.list.mockClear();
  pmd.create.mockClear();
  pmd.update.mockClear();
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
async function approved_npo(
  with_member = true,
  member = `admin-${n + 1}@hope.test`
) {
  const d = test_db.current!.db;
  const npo = (await seed_npo(d, {
    slug: `hope-water-${++n}`,
    name: "Hope Water",
    registration_number: `EIN-QH${n}`,
    url: "https://hope.example",
  }))!;
  if (with_member) {
    const u = (await seed_user(d, member))!;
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
    expect(pmd.create).toHaveBeenCalledExactlyOnceWith({
      domain_name: `${site.label}.better.giving`,
    });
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
    expect(pmd.create).toHaveBeenCalledExactlyOnceWith({
      domain_name: `${site.label}.better.giving`,
    });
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
    // nobody is held waiting on a site, so there is nothing to tell staff
    expect(report_error).not.toHaveBeenCalled();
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

  /** accepted while hosting is on: its row is made with the acceptance, and
   * the applicant is its one member */
  async function accepted_npo() {
    const npo_id = await approved_npo(true, APPLICANT);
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
    const text = await render_text(node as never);
    expect(text).toContain(host_of(site.label));
    expect(site.welcomed_at).not.toBeNull();
  });

  test("carries the applicant's join link from the newest create answer, then holds it no longer", async () => {
    const npo_id = await accepted_npo();
    const hosting = new FakeHosting();

    await handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting);

    const site = (await get_site(db(), npo_id))!;
    const working = hosting.join_links.get(site.label)!.get(APPLICANT)!;
    const html = await render(
      send_email_or_throw.mock.calls[0]![0].node as never
    );
    expect(html).toContain(`href="${working}"`);
    expect(html).toContain("Accept your invitation");
    expect(site.join_links_sealed).toBeNull();
  });

  test("each other member the answer gave a link gets it in their own email", async () => {
    const npo_id = await accepted_npo();
    const d = test_db.current!.db;
    const other = (await seed_user(d, "ben@hope.test"))!;
    await d.insert(user_npo_memberships).values({ user_id: other.id, npo_id });
    const hosting = new FakeHosting();

    await handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting);

    const site = (await get_site(db(), npo_id))!;
    const links = hosting.join_links.get(site.label)!;
    const mails = send_email_or_throw.mock.calls.map((c) => c[0]);
    expect(mails.map((m) => m.to)).toEqual([[APPLICANT], ["ben@hope.test"]]);
    expect(mails.map((m) => m.subject)).toEqual([
      "Good news: Hope Water is approved and your site is live",
      "Better Giving: Your site is live",
    ]);
    // react's text markers dropped, so a sentence reads whole
    const [ada, ben] = (
      await Promise.all(mails.map((m) => render(m.node as never)))
    ).map((html) => html.replaceAll("<!-- -->", ""));
    expect(ada).toContain("Hi Ada,");
    expect(ada).toContain(`href="${links.get(APPLICANT)}"`);
    expect(ada).not.toContain(links.get("ben@hope.test"));
    // only the applicant reads it as their acceptance
    expect(ada).toContain("approved your application");
    expect(ben).not.toContain("approved");
    expect(ben).toContain("Hi there,");
    expect(ben).toContain(`href="${links.get("ben@hope.test")}"`);
  });

  test("an expired link is left out, and the welcome still goes", async () => {
    const npo_id = await accepted_npo();
    const hosting = new FakeHosting();
    vi.mocked(send_test).mockResolvedValueOnce({
      status: 500,
      reason: null,
      excerpt: "",
    } as never);
    await retried(
      handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting)
    );
    const held = JSON.parse(
      unseal((await get_site(db(), npo_id))!.join_links_sealed!)
    );
    await update_site(db(), npo_id, {
      join_links_sealed: seal(
        JSON.stringify(
          held.map((l: object) => ({
            ...l,
            expires_at: "2026-01-01T00:00:00.000Z",
          }))
        )
      ),
    });

    await handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting);

    expect(send_email_or_throw).toHaveBeenCalledOnce();
    const html = await render(
      send_email_or_throw.mock.calls[0]![0].node as never
    );
    expect(html).not.toContain("join?token");
    expect(html).toContain("Sign in at");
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

  test("concurrent send_welcome calls send only one email", async () => {
    const npo_id = await accepted_npo();
    await handle_hosted_site_provision(
      db(),
      { npo_id },
      NOT_LAST,
      new FakeHosting()
    );
    await update_site(db(), npo_id, { welcomed_at: null });
    send_email_or_throw.mockReset();

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    send_email_or_throw.mockImplementationOnce(async () => {
      await gate;
    });

    const first = send_welcome(db(), npo_id);
    const second = send_welcome(db(), npo_id);
    release();
    await Promise.all([first, second]);

    expect(send_email_or_throw).toHaveBeenCalledOnce();
    expect((await get_site(db(), npo_id))!.welcomed_at).not.toBeNull();
  });

  test("greets as 'Hi there,' when the registrant first name is blank", async () => {
    const npo_id = await accepted_npo();
    await test_db
      .current!.db.update(registrations)
      .set({ r_first_name: "" })
      .where(eq(registrations.status_approved_npo_id, npo_id));

    await handle_hosted_site_provision(
      db(),
      { npo_id },
      NOT_LAST,
      new FakeHosting()
    );

    const { node } = send_email_or_throw.mock.calls[0]![0];
    const text = await render_text(node as never);
    expect(text).toContain("Hi there,");
  });

  test("releases welcomed_at when no approved application exists for the nonprofit", async () => {
    const npo_id = await accepted_npo();
    await handle_hosted_site_provision(
      db(),
      { npo_id },
      NOT_LAST,
      new FakeHosting()
    );
    await update_site(db(), npo_id, { welcomed_at: null });
    await test_db
      .current!.db.delete(registrations)
      .where(eq(registrations.status_approved_npo_id, npo_id));
    send_email_or_throw.mockReset();

    await expect(send_welcome(db(), npo_id)).rejects.toThrow(
      `no application for nonprofit ${npo_id}`
    );
    expect(send_email_or_throw).not.toHaveBeenCalled();
    expect((await get_site(db(), npo_id))!.welcomed_at).toBeNull();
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
    const site = (await get_site(db(), npo_id))!;
    expect(site.welcomed_at).not.toBeNull();
    expect(site.join_links_sealed).toBeNull();
    // the retry carries the link the refused send put back
    const html = await render(
      send_email_or_throw.mock.calls[1]![0].node as never
    );
    expect(html).toContain(
      `href="${hosting.join_links.get(site.label)!.get(APPLICANT)}"`
    );
  });

  const BEN = "ben@hope.test";

  const add_member = async (npo_id: number, email: string) => {
    const d = test_db.current!.db;
    const u = (await seed_user(d, email))!;
    await d.insert(user_npo_memberships).values({ user_id: u.id, npo_id });
  };

  const held_of = async (npo_id: number): Promise<IInvitation[]> => {
    const sealed = (await get_site(db(), npo_id))!.join_links_sealed;
    return sealed ? JSON.parse(unseal(sealed)) : [];
  };

  const hold = (npo_id: number, links: IInvitation[]) =>
    update_site(db(), npo_id, {
      join_links_sealed: links.length ? seal(JSON.stringify(links)) : null,
    });

  /** a first run whose site is not ready: its create answer's links are kept
   * and nothing is sent yet */
  async function hold_answer_links(npo_id: number, hosting: FakeHosting) {
    vi.mocked(send_test).mockResolvedValueOnce({
      status: 500,
      reason: null,
      excerpt: "",
    } as never);
    await retried(
      handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting)
    );
    expect(send_email_or_throw).not.toHaveBeenCalled();
    return held_of(npo_id);
  }

  const sent = () => send_email_or_throw.mock.calls.map((c) => c[0]);
  const html_of = async (m: { node: unknown }) =>
    (await render(m.node as never)).replaceAll("<!-- -->", "");
  const refuse = (...emails: string[]) =>
    send_email_or_throw.mockImplementation(async (m) => {
      if (emails.includes(m.to[0]!)) throw new Error("resend down");
    });

  test("when the member's mail is refused after the applicant's went, only the member's link is put back and the retry sends only that", async () => {
    const npo_id = await accepted_npo();
    await add_member(npo_id, BEN);
    const hosting = new FakeHosting();
    refuse(BEN);

    await expect(
      handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting)
    ).rejects.toThrow("resend down");

    const site = (await get_site(db(), npo_id))!;
    expect(site.welcomed_at).not.toBeNull();
    const links = hosting.join_links.get(site.label)!;
    expect(await held_of(npo_id)).toEqual([
      expect.objectContaining({ email: BEN, join_url: links.get(BEN) }),
    ]);

    send_email_or_throw.mockReset();
    await handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting);

    expect(sent().map((m) => m.to)).toEqual([[BEN]]);
    // the retry's only mail, and still not an acceptance
    expect(sent()[0]!.subject).toBe("Better Giving: Your site is live");
    const ben = await html_of(sent()[0]!);
    expect(ben).not.toContain("approved your application");
    expect(ben).toContain(`href="${links.get(BEN)}"`);
    expect(await held_of(npo_id)).toEqual([]);
  });

  test("when the applicant's mail is refused after the member's went, the applicant's link and the welcome are put back and the retry sends only theirs", async () => {
    const npo_id = await accepted_npo();
    await add_member(npo_id, BEN);
    const hosting = new FakeHosting();
    refuse(APPLICANT);

    await expect(
      handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting)
    ).rejects.toThrow("resend down");

    const site = (await get_site(db(), npo_id))!;
    expect(site.welcomed_at).toBeNull();
    const links = hosting.join_links.get(site.label)!;
    expect(await held_of(npo_id)).toEqual([
      expect.objectContaining({
        email: APPLICANT,
        join_url: links.get(APPLICANT),
      }),
    ]);

    send_email_or_throw.mockReset();
    await handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting);

    expect(sent().map((m) => m.to)).toEqual([[APPLICANT]]);
    const html = await html_of(sent()[0]!);
    expect(html).toContain("Hi Ada,");
    expect(html).toContain(`href="${links.get(APPLICANT)}"`);
    expect((await get_site(db(), npo_id))!.welcomed_at).not.toBeNull();
    expect(await held_of(npo_id)).toEqual([]);
  });

  test("a refused send puts links back under a newer link written while it was out", async () => {
    const npo_id = await accepted_npo();
    await add_member(npo_id, BEN);
    const hosting = new FakeHosting();
    const newer: IInvitation = {
      email: APPLICANT,
      join_url: "https://hope.better.giving/join?token=newer",
      expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    };
    send_email_or_throw.mockImplementation(async (m) => {
      // a repair's answer lands between the claim and the refusal
      if (m.to[0] === APPLICANT) await hold(npo_id, [newer]);
      throw new Error("resend down");
    });

    await expect(
      handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting)
    ).rejects.toThrow("resend down");

    const site = (await get_site(db(), npo_id))!;
    const held = await held_of(npo_id);
    expect(held).toHaveLength(2);
    expect(held).toContainEqual(newer);
    expect(held).toContainEqual(
      expect.objectContaining({
        email: BEN,
        join_url: hosting.join_links.get(site.label)!.get(BEN),
      })
    );
  });

  test("a site that fails while its mail is out takes no links back from a refused send", async () => {
    const npo_id = await accepted_npo();
    await add_member(npo_id, BEN);
    const hosting = new FakeHosting();
    send_email_or_throw.mockImplementation(async (m) => {
      // staff mark the site failed between the claim and the refusal
      if (m.to[0] === APPLICANT) {
        await update_site(db(), npo_id, { state: "failed" });
      }
      throw new Error("resend down");
    });

    await expect(
      handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting)
    ).rejects.toThrow("resend down");

    const site = (await get_site(db(), npo_id))!;
    expect(site.join_links_sealed).toBeNull();
    // the welcome claim still goes back, so a later live site can send it
    expect(site.welcomed_at).toBeNull();
  });

  test("a site that fails after the welcome went rethrows the refused member's send and keeps the welcome sent", async () => {
    const npo_id = await accepted_npo();
    await add_member(npo_id, BEN);
    const hosting = new FakeHosting();
    send_email_or_throw.mockImplementation(async (m) => {
      if (m.to[0] !== BEN) return;
      // staff mark the site failed after the welcome went out
      await update_site(db(), npo_id, { state: "failed" });
      throw new Error("resend down");
    });

    await expect(
      handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting)
    ).rejects.toThrow("resend down");

    const site = (await get_site(db(), npo_id))!;
    expect(site.join_links_sealed).toBeNull();
    expect(site.welcomed_at).not.toBeNull();
  });

  test("a site paused while the member's mail is out keeps the links it holds and takes none back from the refused send", async () => {
    const npo_id = await accepted_npo();
    await add_member(npo_id, BEN);
    const hosting = new FakeHosting();
    const newer: IInvitation = {
      email: APPLICANT,
      join_url: "https://hope.better.giving/join?token=newer",
      expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    };
    send_email_or_throw.mockImplementation(async (m) => {
      if (m.to[0] !== BEN) return;
      // a repair's answer lands, then staff pause the site, after the welcome went out
      await hold(npo_id, [newer]);
      await update_site(db(), npo_id, { state: "paused" });
      throw new Error("resend down");
    });

    await expect(
      handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting)
    ).rejects.toThrow("resend down");

    // a put-back merged under the held link would leave two, BEN's among them
    expect(await held_of(npo_id)).toEqual([newer]);
    expect((await get_site(db(), npo_id))!.welcomed_at).not.toBeNull();
  });

  test("the applicant's own link is found whatever the case of the emails", async () => {
    const npo_id = await accepted_npo();
    await test_db
      .current!.db.update(registrations)
      .set({ r_id: "ADA@Hope.test" })
      .where(eq(registrations.status_approved_npo_id, npo_id));
    const hosting = new FakeHosting();

    await handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting);

    const site = (await get_site(db(), npo_id))!;
    // one mail, to the applicant, with their link: not a second for the same person
    expect(sent().map((m) => m.to)).toEqual([["ADA@Hope.test"]]);
    expect(await html_of(sent()[0]!)).toContain(
      `href="${hosting.join_links.get(site.label)!.get(APPLICANT)}"`
    );
  });

  test("an applicant without a link gets the plain welcome while the others get their links", async () => {
    const npo_id = await accepted_npo();
    await add_member(npo_id, BEN);
    const hosting = new FakeHosting();
    const held = await hold_answer_links(npo_id, hosting);
    await hold(
      npo_id,
      held.filter((l) => l.email === BEN)
    );

    await handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting);

    expect(sent().map((m) => m.to)).toEqual([[APPLICANT], [BEN]]);
    const [ada, ben] = await Promise.all(sent().map(html_of));
    expect(ada).toContain("Hi Ada,");
    expect(ada).toContain("Sign in at");
    expect(ada).not.toContain("join?token");
    expect(ben).toContain(
      `href="${held.find((l) => l.email === BEN)!.join_url}"`
    );
  });

  test("a site not from an application holding only expired links clears them and sends nothing", async () => {
    const npo_id = await approved_npo();
    const hosting = new FakeHosting();
    const held = await hold_answer_links(npo_id, hosting);
    expect(held).not.toHaveLength(0);
    await hold(
      npo_id,
      held.map((l) => ({ ...l, expires_at: "2026-01-01T00:00:00.000Z" }))
    );

    await handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting);

    expect(send_email_or_throw).not.toHaveBeenCalled();
    const site = (await get_site(db(), npo_id))!;
    expect(site.ready_at).not.toBeNull();
    expect(site.join_links_sealed).toBeNull();
  });

  test("a missing application leaves the held links as they were", async () => {
    const npo_id = await accepted_npo();
    const hosting = new FakeHosting();
    const held = await hold_answer_links(npo_id, hosting);
    expect(held).not.toHaveLength(0);
    await test_db
      .current!.db.delete(registrations)
      .where(eq(registrations.status_approved_npo_id, npo_id));

    await expect(
      handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting)
    ).rejects.toThrow(`no application for nonprofit ${npo_id}`);

    expect(send_email_or_throw).not.toHaveBeenCalled();
    expect(await held_of(npo_id)).toEqual(held);
    expect((await get_site(db(), npo_id))!.welcomed_at).toBeNull();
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

  // a nonprofit already on the platform was accepted, and told so, long ago,
  // but its team still needs the links to join the site
  test("for a nonprofit accepted earlier, only each member's join link goes", async () => {
    const npo_id = await approved_npo();
    const hosting = new FakeHosting();

    await handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting);

    const site = (await get_site(db(), npo_id))!;
    expect(site.ready_at).not.toBeNull();
    expect(site.welcomed_at).toBeNull();
    expect(send_email_or_throw).toHaveBeenCalledOnce();
    const { node, subject, to } = send_email_or_throw.mock.calls[0]![0];
    expect(to).toEqual([`admin-${n}@hope.test`]);
    expect(subject).toBe("Better Giving: Your site is live");
    const [link] = hosting.join_links.get(site.label)!.values();
    const html = await html_of({ node });
    expect(html).not.toContain("approved your application");
    expect(html).toContain(`href="${link}"`);

    await handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, hosting);
    expect(send_email_or_throw).toHaveBeenCalledOnce();
  });

  // it would wait on a site nobody is building
  test("hosting off at delivery is reported for a nonprofit held for its site", async () => {
    const npo_id = await accepted_npo();

    await handle_hosted_site_provision(db(), { npo_id }, NOT_LAST, null);

    expect(report_error).toHaveBeenCalledOnce();
    expect(send_email_or_throw).not.toHaveBeenCalled();
  });
});

describe("the queue consumer", () => {
  afterEach(() => {
    site_host.client = null;
  });

  const deliver = async (npo_id: number, attempts = 1) => {
    const ack = vi.fn();
    const retry = vi.fn();
    await run_queue(
      {
        queue: "test",
        messages: [
          {
            id: `msg-${npo_id}-${attempts}`,
            attempts,
            body: { kind: "hosted-site-provision", payload: { npo_id } },
            ack,
            retry,
          },
        ],
      },
      { waitUntil: vi.fn(), passThroughOnException: vi.fn() }
    );
    return { ack, retry };
  };

  test("provisions the site and acks the message", async () => {
    const npo_id = await approved_npo();
    const hosting = new FakeHosting();
    site_host.client = hosting;

    const { ack, retry } = await deliver(npo_id, 1);

    expect(ack).toHaveBeenCalledOnce();
    expect(retry).not.toHaveBeenCalled();
    expect(hosting.tenants.size).toBe(1);
  });

  test("an early attempt retries without reporting, and the last attempt reports once and acks", async () => {
    const npo_id = await approved_npo();
    const hosting = new FakeHosting();
    site_host.client = hosting;
    hosting.fail_next_on("put_tenant", retryable);

    const early = await deliver(npo_id, 4);
    expect(early.retry).toHaveBeenCalledOnce();
    expect(early.ack).not.toHaveBeenCalled();
    expect(report_error).not.toHaveBeenCalled();

    await test_db
      .current!.db.update(hosted_sites)
      .set({ updated_at: sql`now() - interval '10 minutes'` })
      .where(eq(hosted_sites.npo_id, npo_id));
    hosting.fail_next_on("put_tenant", retryable);
    const last = await deliver(npo_id, 5);

    expect(last.ack).toHaveBeenCalledOnce();
    expect(last.retry).not.toHaveBeenCalled();
    expect(report_error).toHaveBeenCalledOnce();
  });
});
