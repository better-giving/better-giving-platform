import { eq, type SQL } from "drizzle-orm";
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
import type { TestDb } from "$/pg/test-utils/pglite";

// the requests, the filings and the lock are real pglite; smtp, the queue and
// error reporting are the fakes
const t = vi.hoisted(() => ({ current: null as TestDb | null }));
vi.mock("$/pg/db", () => ({
  db: new Proxy({}, { get: (_, p) => Reflect.get(t.current!.db, p) }),
}));
const send_email_or_throw = vi.hoisted(() => vi.fn(async (_: any) => ({})));
vi.mock("$/email", () => ({ send_email_or_throw }));
const enqueue = vi.hoisted(() => vi.fn(async (_: any) => {}));
vi.mock("$/kit/queue", () => ({ enqueue }));
const report_error = vi.hoisted(() => vi.fn());
vi.mock("@/errors/report", () => ({ report_error }));
// pglite is one session, so two filings cannot overlap and the race on the cap
// cannot be run here. this records, per count of the accounts, whether the
// nonprofit's lock was held
const lock_at_count = vi.hoisted(() => [] as boolean[]);
vi.mock("$/pg/queries/banking", async (orig) => {
  const real = await orig<typeof import("$/pg/queries/banking")>();
  const { sql } = await import("drizzle-orm");
  type Session = {
    execute: (q: SQL) => Promise<{ rows: { n: number }[] }>;
  };
  return {
    ...real,
    npo_bapp_count: async (...args: Parameters<typeof real.npo_bapp_count>) => {
      const [npo_id, tx] = args;
      const res = await (tx as unknown as Session).execute(
        sql`select count(*)::int as n from pg_locks
            where locktype = 'advisory' and granted and pid = pg_backend_pid()
              and ((classid::bigint << 32) | objid::bigint)
                = hashtextextended(${`bank_accounts:npo:${npo_id}`}, 0)`
      );
      lock_at_count.push(res.rows[0]?.n === 1);
      return real.npo_bapp_count(...args);
    },
  };
});

import {
  handle_bank_request_confirm,
  time_left,
} from "#/routes/api.q-handler.$event/handle-bank-request";
import { seed_npo } from "$/__tests__/fixtures/funds";
import {
  confirm_bank_request,
  read_confirm_page,
} from "$/banking/confirm-request";
import { file_from_page } from "$/banking/file-application";
import type { Db } from "$/pg/db";
import { bank_request_put } from "$/pg/queries/bank-change-requests";
import { bank_change_requests, banking_apps } from "$/pg/schema/banking";
import { npos } from "$/pg/schema/npo";
import { create_test_db } from "$/pg/test-utils/pglite";

const db = () => t.current!.db;
const as_db = () => db() as unknown as Db;

const MEMBER = "pat@example.org";
let npo_id: number;
let seq = 0;

beforeAll(async () => {
  t.current = await create_test_db();
}, 30_000);
afterAll(async () => {
  await t.current?.client.close();
});
beforeEach(async () => {
  send_email_or_throw.mockReset();
  send_email_or_throw.mockResolvedValue({});
  enqueue.mockReset();
  report_error.mockReset();
  lock_at_count.length = 0;
  for (const tb of [bank_change_requests, banking_apps, npos])
    await db().delete(tb);
  npo_id = (await seed_npo(db(), {
    name: "Bright Path Trust",
    registration_number: `EIN-CONFIRM-${seq++}`,
  }))!.id;
});

const request = async (wise_recipient_id = "4242", for_npo = npo_id) =>
  (await bank_request_put(as_db(), {
    npo_id: for_npo,
    wise_recipient_id,
    bank_summary: "EUR account ending in 6789",
    bank_statement_url: "r2://private/docs/partner-npo/statement.pdf",
    requested_by: MEMBER,
  }))!;

const row_of = async (id: string) =>
  (
    await db()
      .select()
      .from(bank_change_requests)
      .where(eq(bank_change_requests.id, id))
  )[0]!;

const filings_of = (id: number) =>
  db().select().from(banking_apps).where(eq(banking_apps.npo_id, id));

/** the last email as its reader gets it, and the token its link carries */
const mailed = async () => {
  const [arg] = send_email_or_throw.mock.lastCall!;
  const text = await render(arg.node, { plainText: true });
  const link = text.match(/https?:\/\/\S*\/bank-confirm\S*/)![0];
  return {
    to: arg.to,
    subject: arg.subject,
    text,
    link,
    token: new URL(link).searchParams.get("token")!,
  };
};

/** a request with its link sent: the token the member holds */
const linked = async (wise_recipient_id?: string) => {
  const req = await request(wise_recipient_id);
  await handle_bank_request_confirm({ id: req.id });
  return { req, token: (await mailed()).token };
};

const filed_bapp = (id: string, for_npo = npo_id) =>
  db()
    .insert(banking_apps)
    .values({
      id,
      npo_id: for_npo,
      status: "approved",
      bank_summary: `Bank ${id}`,
      date_created: "2026-06-01T00:00:00.000Z",
    });

describe("the confirm email", () => {
  test("goes to the member who asked, naming the account, nonprofit and expiry, with a link only its hash is stored for", async () => {
    const req = await request();

    await handle_bank_request_confirm({ id: req.id });

    const m = await mailed();
    expect(m.to).toEqual([MEMBER]);
    expect(m.subject).toContain("Bright Path Trust");
    expect(m.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // BASE_URL in .env.test
    expect(m.link).toBe(`http://localhost:4200/bank-confirm?token=${m.token}`);
    expect(m.text).toContain(
      "add EUR account ending in 6789 as a payout account for Bright Path Trust."
    );
    expect(m.text).toContain("This link expires in 72 hours.");
    const row = await row_of(req.id);
    expect(row.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.token_hash).not.toBe(m.token);
    expect(row.token_sent_at).not.toBeNull();
  });

  test("a second ask within ten minutes sends nothing; after it, a fresh link replaces the first and quotes the hours left", async () => {
    const { req, token: first } = await linked();
    const minutes_ago = (n: number) =>
      new Date(Date.now() - n * 60 * 1000).toISOString();
    const set = (v: { token_sent_at: string; expires_at?: string }) =>
      db()
        .update(bank_change_requests)
        .set(v)
        .where(eq(bank_change_requests.id, req.id));

    await set({ token_sent_at: minutes_ago(9) });
    await handle_bank_request_confirm({ id: req.id });
    expect(send_email_or_throw).toHaveBeenCalledTimes(1);

    await set({
      token_sent_at: minutes_ago(11),
      expires_at: new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString(),
    });
    await handle_bank_request_confirm({ id: req.id });

    expect(send_email_or_throw).toHaveBeenCalledTimes(2);
    const second = await mailed();
    expect(second.text).toContain("This link expires in 12 hours.");
    expect(second.token).not.toBe(first);
    expect((await read_confirm_page(as_db(), first)).page.state).toBe("gone");
    expect((await read_confirm_page(as_db(), second.token)).page.state).toBe(
      "ready"
    );
  });

  test("a send that fails takes its link back, so the queue's retry mails at once", async () => {
    const req = await request();
    send_email_or_throw.mockRejectedValueOnce(new Error("smtp down"));

    await expect(handle_bank_request_confirm({ id: req.id })).rejects.toThrow(
      "smtp down"
    );
    const dead = (await mailed()).token;
    expect((await row_of(req.id)).token_hash).toBeNull();

    await handle_bank_request_confirm({ id: req.id });

    expect(send_email_or_throw).toHaveBeenCalledTimes(2);
    expect((await read_confirm_page(as_db(), dead)).page.state).toBe("gone");
  });

  test("nothing goes for a request already confirmed or lapsed", async () => {
    const confirmed = await request("501");
    await db()
      .update(bank_change_requests)
      .set({ confirmed_at: new Date().toISOString() })
      .where(eq(bank_change_requests.id, confirmed.id));
    const lapsed = await request("502");
    await db()
      .update(bank_change_requests)
      .set({ expires_at: new Date(Date.now() - 1000).toISOString() })
      .where(eq(bank_change_requests.id, lapsed.id));

    await handle_bank_request_confirm({ id: confirmed.id });
    await handle_bank_request_confirm({ id: lapsed.id });

    expect(send_email_or_throw).not.toHaveBeenCalled();
  });

  test("a resend quotes the time the request has left, never less than an hour", () => {
    const expires_at = "2026-12-23T10:00:00.000Z";
    expect(time_left(expires_at, new Date("2026-12-22T22:00:00.000Z"))).toBe(
      "12 hours"
    );
    expect(time_left(expires_at, new Date("2026-12-23T09:50:00.000Z"))).toBe(
      "1 hour"
    );
  });
});

describe("the confirm page", () => {
  test("shows the request a live link names", async () => {
    const { token } = await linked();

    expect(await read_confirm_page(as_db(), token)).toEqual({
      status: 200,
      page: {
        state: "ready",
        npo_name: "Bright Path Trust",
        account: "EUR account ending in 6789",
      },
    });
  });

  test("an unknown, malformed or lapsed link is one 404 shape", async () => {
    const { req, token } = await linked();
    const gone = { status: 404, page: { state: "gone" } };

    expect(await read_confirm_page(as_db(), "A".repeat(43))).toEqual(gone);
    expect(await read_confirm_page(as_db(), "not a token")).toEqual(gone);
    const after = new Date(Date.parse(req.expires_at) + 1000);
    expect(await read_confirm_page(as_db(), token, after)).toEqual(gone);
    expect(await confirm_bank_request(as_db(), token, after)).toEqual(gone);
    expect(await filings_of(npo_id)).toEqual([]);
  });
});

describe("confirming", () => {
  test("files the account for staff review, marks the request, then sends the team's notice", async () => {
    const { req, token } = await linked();

    const r = await confirm_bank_request(as_db(), token);

    expect(r).toEqual({
      status: 200,
      page: {
        state: "confirmed",
        npo_name: "Bright Path Trust",
        account: "EUR account ending in 6789",
      },
    });
    expect(await filings_of(npo_id)).toEqual([
      expect.objectContaining({
        id: "4242",
        status: "under-review",
        bank_summary: "EUR account ending in 6789",
        bank_statement_url: "r2://private/docs/partner-npo/statement.pdf",
      }),
    ]);
    expect((await row_of(req.id)).confirmed_at).not.toBeNull();
    expect(enqueue).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        id: "banking-new",
        payload: expect.objectContaining({ npo_id, bank_id: "4242" }),
      })
    );
  });

  test("a second confirm shows it confirmed and files nothing more", async () => {
    const { token } = await linked();
    await confirm_bank_request(as_db(), token);

    const again = await confirm_bank_request(as_db(), token);

    expect(again.page.state).toBe("confirmed");
    expect(await filings_of(npo_id)).toHaveLength(1);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect((await read_confirm_page(as_db(), token)).page.state).toBe(
      "confirmed"
    );
  });

  test("a confirmed link still reads confirmed after the request's 72 hours", async () => {
    const { token } = await linked();
    await confirm_bank_request(as_db(), token);
    const later = new Date(Date.now() + 73 * 60 * 60 * 1000);
    const confirmed = {
      status: 200,
      page: {
        state: "confirmed",
        npo_name: "Bright Path Trust",
        account: "EUR account ending in 6789",
      },
    };

    expect(await read_confirm_page(as_db(), token, later)).toEqual(confirmed);
    expect(await confirm_bank_request(as_db(), token, later)).toEqual(
      confirmed
    );
    expect(await filings_of(npo_id)).toHaveLength(1);
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  test("counts the nonprofit's accounts while holding its account lock", async () => {
    const { token } = await linked();

    await confirm_bank_request(as_db(), token);

    // on a server, another filing for this nonprofit waits for the commit
    expect(lock_at_count).toEqual([true]);
  });

  test("the request being confirmed doesn't count against the cap; other open ones do", async () => {
    for (const id of ["1", "2", "3", "4", "5", "6", "7", "8", "9"])
      await filed_bapp(id);
    const { req, token } = await linked();

    expect((await confirm_bank_request(as_db(), token)).status).toBe(200);
    expect(await filings_of(npo_id)).toHaveLength(10);
    expect((await row_of(req.id)).confirmed_at).not.toBeNull();
  });

  test("a full cap refuses with 409, leaves the request open and tells the team nothing", async () => {
    for (const id of ["1", "2", "3", "4", "5", "6", "7", "8", "9"])
      await filed_bapp(id);
    await request("4243");
    const { req, token } = await linked();

    const r = await confirm_bank_request(as_db(), token);

    expect(r.status).toBe(409);
    expect(r.page).toMatchObject({
      state: "refused",
      message: "You can have up to 10 bank accounts.",
    });
    expect((await row_of(req.id)).confirmed_at).toBeNull();
    expect(await filings_of(npo_id)).toHaveLength(9);
    expect(enqueue).not.toHaveBeenCalled();
    expect((await read_confirm_page(as_db(), token)).page.state).toBe("ready");
  });

  test("an account another nonprofit filed is refused in the page's words", async () => {
    const other = (await seed_npo(db(), {
      registration_number: `EIN-CONFIRM-${seq++}`,
    }))!.id;
    await filed_bapp("4242", other);
    const { token } = await linked();

    const r = await confirm_bank_request(as_db(), token);

    expect(r.status).toBe(409);
    expect(r.page).toMatchObject({
      state: "refused",
      message: "This bank account is already registered to another nonprofit",
    });
  });

  test("a notice the queue refuses is reported; the filing stands", async () => {
    const { token } = await linked();
    enqueue.mockRejectedValueOnce(new Error("queue down"));

    const r = await confirm_bank_request(as_db(), token);

    expect(r.page.state).toBe("confirmed");
    expect(await filings_of(npo_id)).toHaveLength(1);
    expect(report_error).toHaveBeenCalledWith(expect.any(Error), {
      npo_id,
      during: "bank confirm notice",
    });
  });
});

describe("the added notice's dedupe key", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const FILING = {
    wise_recipient_id: "4242",
    bank_summary: "EUR account ending in 6789",
    bank_statement_url: "r2://private/docs/u-1/statement.pdf",
  };
  const keys = () => enqueue.mock.calls.map(([m]) => m.dedupe);

  // postgres trims a fraction's trailing zeros, so these are the times whose
  // stored text differs from the one written
  test.each(["2026-12-09T14:20:00.000Z", "2026-12-09T14:20:00.120Z"])(
    "a retried filing, read back from postgres, repeats the first send's (%s)",
    async (at) => {
      vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(at) });
      await file_from_page(npo_id, FILING, as_db());
      vi.setSystemTime(Date.parse(at) + 5000);
      await file_from_page(npo_id, FILING, as_db());

      const key = `banking.new_${npo_id}_4242_${at.replaceAll(":", "")}`;
      expect(keys()).toEqual([key, key]);
      // both filings counted the accounts while holding the nonprofit's lock
      expect(lock_at_count).toEqual([true, true]);
    }
  );

  test("an account removed and added back gets its own", async () => {
    const at = Date.parse("2026-12-09T14:20:00.000Z");
    vi.useFakeTimers({ toFake: ["Date"], now: at });
    await file_from_page(npo_id, FILING, as_db());
    await db().delete(banking_apps);
    vi.setSystemTime(at + 60_000);
    await file_from_page(npo_id, FILING, as_db());

    expect(keys()).toEqual([
      `banking.new_${npo_id}_4242_2026-12-09T142000.000Z`,
      `banking.new_${npo_id}_4242_2026-12-09T142100.000Z`,
    ]);
  });
});
