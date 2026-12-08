import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const fail = vi.hoisted(() => ({ mail: false }));
const mails = vi.hoisted(
  () => [] as Array<{ to: string[]; subject: string; node: unknown }>
);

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
vi.mock("$/email", () => ({
  send_email_or_throw: vi.fn(async (m: never) => {
    if (fail.mail) throw new Error("smtp down");
    mails.push(m);
  }),
  sender: "t <t@t.com>",
}));
vi.mock("$/kit/queue", () => ({
  receiver: {},
  client: {},
  enqueue: vi.fn(async () => {}),
  don_dist: vi.fn(),
  verify_qstash: vi.fn(),
}));
vi.mock("#/.server/auth", async () =>
  (await import("$/auth/test-utils")).make_auth_mock({ user_ctx: true })
);
vi.mock("#/.server/toast", async () => {
  const { redirect } = await import("react-router");
  return { redirectWithSuccess: vi.fn((url: string) => redirect(url)) };
});

import { createHash } from "node:crypto";
import { render } from "react-email";
import { RouterContextProvider } from "react-router";
import { admin_ctx, site_ctx, user_ctx } from "#/.server/auth";
import { seed_npo } from "#/__tests__/fixtures/funds";
import { site_user_id } from "@/site-pages";
import { bapp_get, bapp_put } from "$/pg/queries/banking";
import { banking_apps } from "$/pg/schema/banking";
import {
  hosted_sites,
  site_bank_codes,
  site_sessions,
} from "$/pg/schema/hosted-sites";
import { npos } from "$/pg/schema/npo";
import { create_test_db } from "$/pg/test-utils/pglite";
import { is_unlocked, send_code, verify_code } from "$/site-auth/bank-code";
import { action, loader } from "./api";

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

const db = () => test_db.current!.db;
const sid = createHash("sha256").update("tok").digest("hex");
const site = { id: sid, npo_id: 0, email: "marisol@lanternstreet.org" };

beforeEach(async () => {
  mails.length = 0;
  fail.mail = false;
  await db().delete(site_bank_codes);
  await db().delete(site_sessions);
  await db().delete(hosted_sites);
  await db().delete(npos);
  const npo = await seed_npo(db(), { slug: "l", registration_number: "EIN-Z" });
  site.npo_id = npo.id;
  await db()
    .insert(site_sessions)
    .values({
      id: sid,
      npo_id: npo.id,
      email: site.email,
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    });
});

const ctx = (as_site: boolean) => {
  const context = new RouterContextProvider();
  if (as_site) context.set(site_ctx, site as never);
  return context;
};
const code_of = async () => {
  const html = await render(mails.at(-1)!.node as never);
  return html.match(/>(\d{6})</)![1];
};
const form = (fields: Record<string, string>) =>
  new Request("https://app.test/admin/1/banking/new", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
  });
const act = (fields: Record<string, string>) =>
  (action as any)({ request: form(fields), context: ctx(true) });

describe("the bank page for a site session", () => {
  it("emails a code to the person's address on arrival, and shows the step", async () => {
    const res: any = await (loader as any)({ context: ctx(true) });
    expect(mails).toHaveLength(1);
    expect(mails[0].to).toEqual([site.email]);
    expect(mails[0].subject).toContain("bank account code");
    expect(res.step).toMatchObject({ state: "ask", email: site.email });
    expect(res.step.wait_s).toBeGreaterThan(0);
    // a reload inside the wait sends nothing more
    await (loader as any)({ context: ctx(true) });
    expect(mails).toHaveLength(1);
  });

  it("a person with a Better Giving account (no site session) gets no step and no mail", async () => {
    const res: any = await (loader as any)({ context: ctx(false) });
    expect(res).toEqual({ step: null });
    expect(mails).toHaveLength(0);
  });

  it("a wrong code, then the right one, opens the form and the step is gone", async () => {
    await (loader as any)({ context: ctx(true) });
    const code = await code_of();
    const wrong: any = await act({
      intent: "verify",
      code: code === "000000" ? "111111" : "000000",
    });
    expect(wrong).toMatchObject({ state: "wrong", tries_left: 4 });
    expect(await act({ intent: "verify", code })).toEqual({ state: "ok" });
    expect(await is_unlocked(db() as never, sid)).toBe(true);
    expect(
      ((await (loader as any)({ context: ctx(true) })) as any).step
    ).toBeNull();
  });

  it("five wrong codes lock it, and the page then shows only Send a new code", async () => {
    await (loader as any)({ context: ctx(true) });
    const code = await code_of();
    const bad = code === "000000" ? "111111" : "000000";
    let last: any;
    for (let i = 0; i < 5; i++)
      last = await act({ intent: "verify", code: bad });
    expect(last).toEqual({ state: "too_many" });
    expect(await act({ intent: "verify", code })).toEqual({
      state: "too_many",
    });
    const page: any = await (loader as any)({ context: ctx(true) });
    expect(page.step.state).toBe("too_many");
  });

  it("an expired code is answered as expired and a new one is emailed", async () => {
    await (loader as any)({ context: ctx(true) });
    const code = await code_of();
    await db()
      .update(site_bank_codes)
      .set({
        sent_at: new Date(Date.now() - 11 * 60_000).toISOString(),
        expires_at: new Date(Date.now() - 60_000).toISOString(),
      });
    const res: any = await act({ intent: "verify", code });
    expect(res.state).toBe("expired");
    expect(mails).toHaveLength(2);
    expect(await code_of()).not.toBe(code);
  });

  it("a code that could not be emailed is not a code: no wait starts and the next press sends", async () => {
    fail.mail = true;
    const failed: any = await act({ intent: "send" });
    expect(failed).toMatchObject({ sent: false, failed: true });
    expect(await db().select().from(site_bank_codes)).toHaveLength(0);
    fail.mail = false;
    expect(await act({ intent: "send" })).toMatchObject({ sent: true });
    expect(mails).toHaveLength(1);
  });

  it("an expired code whose replacement cannot be emailed says so instead of failing the page", async () => {
    await (loader as any)({ context: ctx(true) });
    const code = await code_of();
    await db()
      .update(site_bank_codes)
      .set({
        sent_at: new Date(Date.now() - 11 * 60_000).toISOString(),
        expires_at: new Date(Date.now() - 60_000).toISOString(),
      });
    fail.mail = true;
    const res: any = await act({ intent: "verify", code });
    expect(res).toMatchObject({ state: "expired", failed: true });
  });

  it("a wrong entry after the wait reruns the page without emailing a new code over the one in hand", async () => {
    await (loader as any)({ context: ctx(true) });
    await db()
      .update(site_bank_codes)
      .set({
        sent_at: new Date(Date.now() - 40_000).toISOString(),
      });
    await act({ intent: "verify", code: "000000" });
    await (loader as any)({ context: ctx(true) });
    expect(mails).toHaveLength(1);
  });

  it("asking for another code inside thirty seconds is turned down", async () => {
    await (loader as any)({ context: ctx(true) });
    const res: any = await act({ intent: "send" });
    expect(res.sent).toBe(false);
    expect(res.wait_s).toBeGreaterThan(0);
    expect(mails).toHaveLength(1);
  });

  it("the code is in the mail and nowhere in an answer", async () => {
    const page: any = await (loader as any)({ context: ctx(true) });
    const code = await code_of();
    const answers = [
      page,
      await act({ intent: "send" }),
      await act({ intent: "verify", code: "999999" }),
    ];
    expect(JSON.stringify(answers)).not.toContain(code);
  });

  it("a form post with no site session is refused", async () => {
    const res: any = await (action as any)({
      request: form({ intent: "send" }),
      context: ctx(false),
    });
    expect(res.init?.status ?? res.status).toBeGreaterThanOrEqual(400);
    expect(mails).toHaveLength(0);
  });
});

describe("filing a bank account as a site session", () => {
  /** the private store `.env.test`'s token names */
  const STORE = "https://testprivate.private.blob.vercel-storage.com";
  const mine = () => `${STORE}/docs/${site_user_id(site)}/statement-abc.pdf`;

  /** the emailed code, sent and entered right */
  const unlock = async () => {
    let code = "";
    await send_code(db() as never, {
      session_id: sid,
      mail: async (c) => {
        code = c;
      },
    });
    expect(await verify_code(db() as never, { session_id: sid, code })).toEqual(
      { state: "ok" }
    );
  };
  /** the post that files a new account, as the layout leaves the request */
  const file = (recipient: string, statement = mine()) => {
    const context = ctx(true);
    context.set(admin_ctx, site.npo_id);
    context.set(user_ctx, { id: site_user_id(site) } as never);
    return (action as any)({
      request: new Request(
        `https://app.test/admin/${site.npo_id}/banking/new`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            wiseRecipientID: recipient,
            endowmentID: site.npo_id,
            bankSummary: "USD account ending in 1234",
            bankStatementFile: { name: "s.pdf", publicUrl: statement },
          }),
        }
      ),
      params: { id: String(site.npo_id) },
      context,
    }) as Promise<Response>;
  };
  const status_of = (r: Response | any) => r.init?.status ?? r.status;
  const row = (id: string) => ({
    id,
    bank_summary: "USD account ending in 1234",
    bank_statement_url: "https://x/y.pdf",
    rejection_reason: "",
    status: "under-review" as const,
    date_created: new Date().toISOString(),
  });

  beforeEach(async () => {
    await db().delete(banking_apps);
    await unlock();
  });

  it("a post refused on the way leaves the code valid: a statement that is not the member's own", async () => {
    const res = await file("40000001", `${STORE}/docs/someone-else/s.pdf`);
    expect(status_of(res)).toBe(400);
    expect(await is_unlocked(db() as never, sid)).toBe(true);
  });

  it("... a recipient already on file for another nonprofit", async () => {
    const other = await seed_npo(db(), {
      slug: "o",
      registration_number: "EIN-O",
    });
    await bapp_put(db() as never, { ...row("40000001"), npo_id: other.id });

    expect(status_of(await file("40000001"))).toBe(409);
    expect(await is_unlocked(db() as never, sid)).toBe(true);
  });

  it("... the ten-account cap", async () => {
    for (let i = 0; i < 10; i++) {
      await bapp_put(db() as never, {
        ...row(`3000000${i}`),
        npo_id: site.npo_id,
      });
    }
    expect(status_of(await file("40000001"))).toBe(400);
    expect(await is_unlocked(db() as never, sid)).toBe(true);
  });

  it("a post that files the account spends the code, and the next post is refused", async () => {
    expect(status_of(await file("40000001"))).toBe(302);
    expect((await bapp_get("40000001"))?.npo_id).toBe(site.npo_id);
    expect(await is_unlocked(db() as never, sid)).toBe(false);

    expect(status_of(await file("40000002"))).toBe(403);
    expect(await bapp_get("40000002")).toBeFalsy();
  });

  it("two posts racing for one code file one account", async () => {
    const both = await Promise.all([file("40000001"), file("40000002")]);

    expect(both.map(status_of).sort()).toEqual([302, 403]);
    const filed = (await bapp_get("40000001")) ? 1 : 0;
    expect(filed + ((await bapp_get("40000002")) ? 1 : 0)).toBe(1);
  });

  it("a retried submit of an account already on file succeeds and gives the code back", async () => {
    await bapp_put(db() as never, { ...row("40000001"), npo_id: site.npo_id });

    expect(status_of(await file("40000001"))).toBe(302);
    expect(await is_unlocked(db() as never, sid)).toBe(true);
  });
});
