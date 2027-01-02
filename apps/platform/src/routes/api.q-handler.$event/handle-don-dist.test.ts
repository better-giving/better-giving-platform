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
import type { IDonDistPayload } from "@/queue";
import type { TestDb } from "$/pg/test-utils/pglite";

// the hook body is the seam: the dist row (the notice lease) is real pglite;
// the other queries, smtp and error reporting are the fakes.
const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
vi.mock("$/pg/db", () => ({
  db: new Proxy({} as any, {
    get(_, prop) {
      return (test_db.current!.db as any)[prop];
    },
  }),
}));
const query_webhooks = vi.hoisted(() => vi.fn());
const delete_webhook = vi.hoisted(() => vi.fn());
vi.mock("$/pg/queries/webhook", () => ({ query_webhooks, delete_webhook }));
const npo_get = vi.hoisted(() =>
  vi.fn(async (_: number): Promise<any> => null)
);
vi.mock("$/pg/queries/npo", () => ({ npo_get }));
const country = vi.hoisted(() => ({
  country_metrics_time_get: vi.fn(async (): Promise<number | null> => null),
  country_time_update: vi.fn(),
  country_update: vi.fn(),
}));
vi.mock("$/pg/queries/country", () => country);
const npo_admins = vi.hoisted(() =>
  vi.fn(async (_: number): Promise<{ email: string }[]> => [])
);
vi.mock("$/pg/queries/user", () => ({ npo_admins }));
// the handler mails through the throwing variant: a refusal has to reach it
const send_email_or_throw = vi.hoisted(() => vi.fn(async (_: any) => ({})));
vi.mock("$/email", () => ({ send_email_or_throw }));
const report_error = vi.hoisted(() => vi.fn());
const report_degraded = vi.hoisted(() => vi.fn());
vi.mock("@/errors/report", () => ({ report_error, report_degraded }));
// real against pglite; wrapped so a test can make one write reject
const dist_writes = vi.hoisted(() => ({
  release_dist_notice: vi.fn(),
  mark_dist_notice_sent: vi.fn(),
  count_dist_metric: vi.fn(),
  mark_dist_hooks_sent: vi.fn(),
}));
vi.mock("$/pg/queries/dist", async (actual) => {
  const real = await actual<typeof import("$/pg/queries/dist")>();
  dist_writes.release_dist_notice.mockImplementation(real.release_dist_notice);
  dist_writes.mark_dist_notice_sent.mockImplementation(
    real.mark_dist_notice_sent
  );
  dist_writes.count_dist_metric.mockImplementation(real.count_dist_metric);
  dist_writes.mark_dist_hooks_sent.mockImplementation(
    real.mark_dist_hooks_sent
  );
  return { ...real, ...dist_writes };
});

import { eq } from "drizzle-orm";
import { render_text } from "emails/render-text";
import { bitcoin_arrival } from "#/__tests__/fixtures/bitcoin-arrival";
import { seed_npo } from "$/__tests__/fixtures/funds";
import { seed_partner } from "$/__tests__/fixtures/partner";
import { db as app_db } from "$/pg/db";
import { claim_dist_notice } from "$/pg/queries/dist";
import { dists } from "$/pg/schema/dist";
import { donations } from "$/pg/schema/donation";
import { npos } from "$/pg/schema/npo";
import {
  partner_keys,
  partner_payments,
  partner_tenants,
} from "$/pg/schema/partner";
import { rev_logs } from "$/pg/schema/revenue";
import { create_test_db } from "$/pg/test-utils/pglite";
import { handle_don_dist } from "./handle-don-dist";
import { handle_tip_received } from "./handle-rev-log";

const db = () => test_db.current!.db;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

// the payload's `id` is its dist row's id
beforeEach(async () => {
  await db().delete(rev_logs);
  await db().delete(partner_payments);
  await db().delete(partner_keys);
  await db().delete(partner_tenants);
  await db().delete(dists);
  await db().delete(donations);
  await db().delete(npos);
  await db().insert(donations).values({
    id: "don-1",
    upusd: 1,
    status: "settled",
    amount_base: 100,
    amount_tip: 0,
    amount_fee_allowance: 0,
    currency: "EUR",
    frequency: "one-time",
    source: "bg-marketplace",
    via: "stripe:card",
  });
  await db().insert(dists).values({
    id: "don-1",
    donation_id: "don-1",
    status: "settled",
    date_created: "2026-09-20T10:00:00.000Z",
    amount_denom: "EUR",
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  npo_get.mockResolvedValue(null);
  country.country_metrics_time_get.mockResolvedValue(null);
});

const eur_gift: IDonDistPayload = {
  id: "don-1",
  date_created: "2026-09-20T10:00:00.000Z",
  amount: 100,
  amount_usd: 108.5,
  amount_denom: "EUR",
  frequency: "one-time",
  via: "stripe:card",
  source: "bg-marketplace",
  to_id: 42,
  to_name: "Save the Whales",
  net: 105,
  sttl_date: "2026-09-21T10:00:00.000Z",
  from_email: "ada@test.com",
  from: { name: "Ada Lovelace" },
};

describe("handle_don_dist webhooks", () => {
  test("a non-USD gift reaches the hook in its own currency", async () => {
    query_webhooks.mockResolvedValue([
      { id: "hook-1", npo_id: 42, url: "https://hooks.zapier.com/hooks/1" },
    ]);
    const fetch_spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("ok", { status: 200 }));

    await handle_don_dist(app_db, eur_gift);

    expect(fetch_spy).toHaveBeenCalledOnce();
    const [url, init] = fetch_spy.mock.calls[0];
    expect(url).toBe("https://hooks.zapier.com/hooks/1");
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({ amount: 100, currency: "EUR" });
  });

  test("a hook whose fetch throws doesn't stop the next one", async () => {
    query_webhooks.mockResolvedValue([
      { id: "hook-dead", npo_id: 42, url: "https://hooks.zapier.com/dead" },
      { id: "hook-live", npo_id: 42, url: "https://hooks.zapier.com/hooks/2" },
    ]);
    const fetch_spy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url) => {
        if (url === "https://hooks.zapier.com/dead")
          throw new TypeError("fetch failed");
        return new Response("ok", { status: 200 });
      });

    await handle_don_dist(app_db, eur_gift);

    expect(fetch_spy.mock.calls.map(([url]) => url)).toContain(
      "https://hooks.zapier.com/hooks/2"
    );
    expect(report_error).toHaveBeenCalledOnce();
    expect(report_error.mock.calls[0]![1]).toEqual({
      webhook_id: "hook-dead",
      npo_id: 42,
    });
  });

  test("a hook that never answers is cut off by its timeout", async () => {
    query_webhooks.mockResolvedValue([
      { id: "hook-hang", npo_id: 42, url: "https://hooks.zapier.com/hang" },
      { id: "hook-live", npo_id: 42, url: "https://hooks.zapier.com/hooks/2" },
    ]);
    // the timeout signal is the clock: firing it by hand keeps the test off real time
    const clock = new AbortController();
    const timeout_spy = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(clock.signal);
    const fetch_spy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url, init) => {
        if (url !== "https://hooks.zapier.com/hang") {
          return new Response("ok", { status: 200 });
        }
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal!.reason)
          );
        });
      });

    const run = handle_don_dist(app_db, eur_gift);
    await vi.waitFor(() => expect(fetch_spy).toHaveBeenCalledTimes(2));
    clock.abort(new DOMException("timed out", "TimeoutError"));
    await run;

    expect(fetch_spy.mock.calls.map(([url]) => url)).toContain(
      "https://hooks.zapier.com/hooks/2"
    );
    expect(report_error).toHaveBeenCalledOnce();
    expect(report_error.mock.calls[0]![1]).toEqual({
      webhook_id: "hook-hang",
      npo_id: 42,
    });
    expect(timeout_spy.mock.calls).toEqual([[10_000], [10_000]]);
  });

  test("a 2xx's body is cancelled without waiting for it to arrive", async () => {
    query_webhooks.mockResolvedValue([
      { id: "hook-1", npo_id: 42, url: "https://hooks.zapier.com/hooks/1" },
    ]);
    const cancel = vi.fn();
    const stalled_body = new ReadableStream({ cancel });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(stalled_body, { status: 200 })
    );

    await handle_don_dist(app_db, eur_gift);

    expect(cancel).toHaveBeenCalledOnce();
    expect(report_error).not.toHaveBeenCalled();
  });

  test("a 2xx is delivered even if its response body errors", async () => {
    query_webhooks.mockResolvedValue([
      { id: "hook-1", npo_id: 42, url: "https://hooks.zapier.com/hooks/1" },
    ]);
    const broken_body = new ReadableStream({
      start: (c) => c.error(new Error("connection reset")),
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(broken_body, { status: 200 })
    );

    await handle_don_dist(app_db, eur_gift);

    expect(report_error).not.toHaveBeenCalled();
  });

  test("a failed hook is reported by id and status, never its body", async () => {
    query_webhooks.mockResolvedValue([
      { id: "hook-1", npo_id: 42, url: "https://hooks.zapier.com/hooks/1" },
    ]);
    const cancel = vi.fn();
    const echoing_body = new ReadableStream({
      start: (c) => c.enqueue(new TextEncoder().encode("ada@test.com echoed")),
      cancel,
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(echoing_body, { status: 502 })
    );

    await handle_don_dist(app_db, eur_gift);

    expect(report_error).toHaveBeenCalledOnce();
    const [err, context] = report_error.mock.calls[0]!;
    expect(err.message).toBe("webhook hook-1 -> 502");
    expect(context).toEqual({ webhook_id: "hook-1", npo_id: 42, status: 502 });
    expect(cancel).toHaveBeenCalledOnce();
  });

  test("a hook that redirects is not followed and is reported", async () => {
    const { createServer } = await import("node:http");
    const hits: string[] = [];
    const server = createServer((req, res) => {
      hits.push(req.url!);
      if (req.url === "/hook") {
        res.writeHead(302, { location: "/internal" }).end();
      } else res.writeHead(200).end();
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const { port } = server.address() as { port: number };
    query_webhooks.mockResolvedValue([
      { id: "hook-1", npo_id: 42, url: "https://hooks.zapier.com/hook" },
    ]);
    // real fetch, with zapier's origin pointed at the local server
    const real_fetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((url, init) =>
      real_fetch(
        String(url).replace(
          "https://hooks.zapier.com",
          `http://127.0.0.1:${port}`
        ),
        init
      )
    );

    await handle_don_dist(app_db, eur_gift).finally(() => server.close());

    expect(hits).toEqual(["/hook"]);
    expect(report_error.mock.calls[0]![1]).toEqual({
      webhook_id: "hook-1",
      npo_id: 42,
      status: 302,
    });
  });

  test("a stored url off zapier is never posted to: its row is deleted and reported by id", async () => {
    query_webhooks.mockResolvedValue([
      { id: "hook-evil", npo_id: 42, url: "http://169.254.169.254/x" },
      { id: "hook-live", npo_id: 42, url: "https://hooks.zapier.com/hooks/2" },
    ]);
    const fetch_spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("ok", { status: 200 }));

    await handle_don_dist(app_db, eur_gift);

    expect(fetch_spy.mock.calls.map(([url]) => url)).toEqual([
      "https://hooks.zapier.com/hooks/2",
    ]);
    expect(delete_webhook).toHaveBeenCalledExactlyOnceWith("hook-evil", 42);
    expect(report_error).toHaveBeenCalledOnce();
    const [err, context] = report_error.mock.calls[0]!;
    expect(context).toEqual({ webhook_id: "hook-evil", npo_id: 42 });
    expect(err.message).not.toContain("169.254");
  });
});

describe("handle_don_dist hook status", () => {
  const two_hooks = [
    { id: "hook-a", npo_id: 42, url: "https://hooks.zapier.com/hooks/a" },
    { id: "hook-b", npo_id: 42, url: "https://hooks.zapier.com/hooks/b" },
  ];
  const answer_a_with = (status: number) =>
    vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url) =>
        url === "https://hooks.zapier.com/hooks/a"
          ? new Response("", { status })
          : new Response("ok", { status: 200 })
      );

  test("a 410 unsubscribes that hook and reports nothing", async () => {
    query_webhooks.mockResolvedValue(two_hooks);
    answer_a_with(410);

    await handle_don_dist(app_db, eur_gift);

    expect(delete_webhook).toHaveBeenCalledOnce();
    expect(delete_webhook).toHaveBeenCalledWith("hook-a", 42);
    expect(report_error).not.toHaveBeenCalled();
  });

  test("a 410's body is cancelled", async () => {
    query_webhooks.mockResolvedValue(two_hooks.slice(0, 1));
    const cancel = vi.fn();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(new ReadableStream({ cancel }), { status: 410 })
    );

    await handle_don_dist(app_db, eur_gift);

    expect(cancel).toHaveBeenCalledOnce();
  });

  test("a 410 whose unsubscribe fails is reported once, without the url", async () => {
    query_webhooks.mockResolvedValue(two_hooks);
    answer_a_with(410);
    delete_webhook.mockRejectedValueOnce(new Error("db unavailable"));

    await handle_don_dist(app_db, eur_gift);

    expect(report_error).toHaveBeenCalledOnce();
    const [err, context] = report_error.mock.calls[0]!;
    expect(context).toEqual({ webhook_id: "hook-a", npo_id: 42 });
    expect(err.message).not.toContain("hooks.zapier.com");
  });

  test("a 500 keeps that hook subscribed and is reported", async () => {
    query_webhooks.mockResolvedValue(two_hooks);
    answer_a_with(500);

    await handle_don_dist(app_db, eur_gift);

    expect(delete_webhook).not.toHaveBeenCalled();
    expect(report_error).toHaveBeenCalledOnce();
    const [err, context] = report_error.mock.calls[0]!;
    expect(context).toEqual({ webhook_id: "hook-a", npo_id: 42, status: 500 });
    expect(err.message).not.toContain("hooks.zapier.com");
  });
});

describe("handle_don_dist redelivery", () => {
  const one_hook = [
    { id: "hook-1", npo_id: 42, url: "https://hooks.zapier.com/hooks/1" },
  ];
  const with_metrics = () => {
    npo_get.mockResolvedValue({ hq_country: "Philippines" });
    country.country_metrics_time_get.mockResolvedValue(2638);
  };

  test("the same message handled twice counts, posts and mails once", async () => {
    query_webhooks.mockResolvedValue(one_hook);
    with_metrics();
    const fetch_spy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response("ok", { status: 200 }));

    await handle_don_dist(app_db, eur_gift);
    await handle_don_dist(app_db, eur_gift);

    expect(country.country_update).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.objectContaining({ country_key: "philippines", inc_amount: 105 })
    );
    expect(fetch_spy.mock.calls.map(([url]) => url)).toEqual([
      "https://hooks.zapier.com/hooks/1",
    ]);
    expect(send_email_or_throw).toHaveBeenCalledOnce();
  });

  test("a refused npo mail gives the notice back, and the redelivery runs it once", async () => {
    query_webhooks.mockResolvedValue(one_hook);
    with_metrics();
    const fetch_spy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response("ok", { status: 200 }));
    const refusal = new Error("550 mailbox unavailable");
    send_email_or_throw.mockRejectedValueOnce(refusal);

    await expect(handle_don_dist(app_db, eur_gift)).rejects.toBe(refusal);
    expect(fetch_spy).not.toHaveBeenCalled();
    expect(country.country_update).not.toHaveBeenCalled();

    await handle_don_dist(app_db, eur_gift);
    await handle_don_dist(app_db, eur_gift);

    expect(send_email_or_throw).toHaveBeenCalledTimes(2);
    expect(fetch_spy).toHaveBeenCalledOnce();
    expect(country.country_update).toHaveBeenCalledOnce();
  });

  test("a failed admin lookup gives the notice back unsent, and the redelivery mails the admins", async () => {
    query_webhooks.mockResolvedValue([]);
    const outage = new Error("connection terminated");
    npo_admins.mockRejectedValueOnce(outage);
    npo_admins.mockResolvedValueOnce([{ email: "admin@whales.org" }]);

    await expect(handle_don_dist(app_db, eur_gift)).rejects.toBe(outage);
    expect(send_email_or_throw).not.toHaveBeenCalled();

    await handle_don_dist(app_db, eur_gift);

    expect(send_email_or_throw).toHaveBeenCalledOnce();
    // the admins and staff share one mail, so its subject is the nonprofit's
    expect(send_email_or_throw.mock.calls[0]![0]).toMatchObject({
      to: ["admin@whales.org"],
      bcc: ["inbox@staff.test"],
      subject: "Donation to Save the Whales",
    });
  });

  test("staff alone get the notice, under the staff subject, when the npo has no admin", async () => {
    query_webhooks.mockResolvedValue([]);

    await handle_don_dist(app_db, eur_gift);

    expect(send_email_or_throw).toHaveBeenCalledOnce();
    const [mail] = send_email_or_throw.mock.calls[0]!;
    expect(mail.to).toEqual(["inbox@staff.test"]);
    expect(mail.bcc).toBeUndefined();
    expect(mail.subject).toBe("[Test] Donation to Save the Whales");
  });

  test("a metric write that throws fails the run, and the redelivery counts once without mailing again", async () => {
    query_webhooks.mockResolvedValue(one_hook);
    with_metrics();
    const fetch_spy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response("ok", { status: 200 }));
    const outage = new Error("connection terminated");
    country.country_update.mockRejectedValueOnce(outage);

    await expect(handle_don_dist(app_db, eur_gift)).rejects.toBe(outage);
    expect(fetch_spy).not.toHaveBeenCalled();

    await handle_don_dist(app_db, eur_gift);
    await handle_don_dist(app_db, eur_gift);

    expect(send_email_or_throw).toHaveBeenCalledOnce();
    // the failed write and the one that landed; the replay counts nothing
    expect(country.country_update).toHaveBeenCalledTimes(2);
    // on the stamp's transaction, so the failed one rolled the stamp back
    expect(country.country_update.mock.calls[1]![0]).not.toBe(app_db);
    expect(fetch_spy).toHaveBeenCalledOnce();
  });

  test("a failed hook lookup fails the run, and the redelivery posts once without mailing or counting again", async () => {
    with_metrics();
    const fetch_spy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response("ok", { status: 200 }));
    const outage = new Error("connection terminated");
    query_webhooks.mockRejectedValueOnce(outage);
    query_webhooks.mockResolvedValue(one_hook);

    await expect(handle_don_dist(app_db, eur_gift)).rejects.toBe(outage);

    await handle_don_dist(app_db, eur_gift);
    await handle_don_dist(app_db, eur_gift);

    expect(send_email_or_throw).toHaveBeenCalledOnce();
    expect(country.country_update).toHaveBeenCalledOnce();
    expect(fetch_spy).toHaveBeenCalledOnce();
  });

  test("a dist whose mail alone is stamped counts and posts, and mails nothing", async () => {
    query_webhooks.mockResolvedValue(one_hook);
    with_metrics();
    const fetch_spy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response("ok", { status: 200 }));
    await db()
      .update(dists)
      .set({ notice_sent_at: "2026-09-21T10:00:00.000Z" })
      .where(eq(dists.id, "don-1"));

    await handle_don_dist(app_db, eur_gift);

    expect(send_email_or_throw).not.toHaveBeenCalled();
    expect(country.country_update).toHaveBeenCalledOnce();
    expect(fetch_spy).toHaveBeenCalledOnce();
  });

  test("an npo with no country still stamps its metric, so a redelivery doesn't look it up again", async () => {
    npo_get.mockResolvedValue({ hq_country: null });
    country.country_metrics_time_get.mockResolvedValue(2638);
    // the hooks fail so the claim comes back and the redelivery runs
    const outage = new Error("connection terminated");
    query_webhooks.mockRejectedValueOnce(outage);
    query_webhooks.mockResolvedValue([]);

    await expect(handle_don_dist(app_db, eur_gift)).rejects.toBe(outage);
    await handle_don_dist(app_db, eur_gift);

    expect(npo_get).toHaveBeenCalledOnce();
    expect(country.country_update).not.toHaveBeenCalled();
    expect(query_webhooks).toHaveBeenCalledTimes(2);
  });

  describe("step stamps", () => {
    // only setTimeout is faked: the backoff is the clock under test, and
    // pglite's own scheduling stays real
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setTimeout"] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });
    const backoff_queued = async (run: Promise<unknown>) => {
      let settled = false;
      run.then(
        () => (settled = true),
        () => (settled = true)
      );
      while (vi.getTimerCount() === 0) {
        if (settled) throw new Error("the run settled without a backoff");
        await new Promise((ok) => setImmediate(ok));
      }
    };

    test("a stamp that fails once is retried after 200ms, and nothing is reported", async () => {
      query_webhooks.mockResolvedValue([]);
      dist_writes.mark_dist_notice_sent.mockRejectedValueOnce(
        new Error("connection terminated")
      );

      const run = handle_don_dist(app_db, eur_gift);
      await backoff_queued(run);
      await vi.advanceTimersByTimeAsync(199);
      expect(dist_writes.mark_dist_notice_sent).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1);
      await run;

      expect(dist_writes.mark_dist_notice_sent).toHaveBeenCalledTimes(2);
      expect(report_error).not.toHaveBeenCalled();
      // stamped: a replay finds the notice done and mails nothing
      await handle_don_dist(app_db, eur_gift);
      expect(send_email_or_throw).toHaveBeenCalledOnce();
    });

    test("a stamp that fails every attempt is reported and thrown before the metric and hooks, which the redelivery runs once", async () => {
      query_webhooks.mockResolvedValue(one_hook);
      with_metrics();
      const fetch_spy = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () => new Response("ok", { status: 200 }));
      const outage = new Error("connection terminated");
      dist_writes.mark_dist_notice_sent.mockRejectedValue(outage);

      const run = handle_don_dist(app_db, eur_gift);
      const failed = run.then(
        () => null,
        (e: unknown) => e
      );
      await backoff_queued(run);
      await vi.advanceTimersByTimeAsync(200);
      await backoff_queued(run);
      await vi.advanceTimersByTimeAsync(999);
      expect(dist_writes.mark_dist_notice_sent).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      const err = (await failed) as Error;

      expect(dist_writes.mark_dist_notice_sent).toHaveBeenCalledTimes(3);
      expect(err.message).toMatch(/dist don-1 .*unstamped/);
      expect(err.cause).toBe(outage);
      expect(report_error).toHaveBeenCalledExactlyOnceWith(err, {
        dist_id: "don-1",
      });
      expect(country.country_update).not.toHaveBeenCalled();
      expect(fetch_spy).not.toHaveBeenCalled();

      // the claim stays held, so the redelivery waits out the lease
      vi.useRealTimers();
      dist_writes.mark_dist_notice_sent.mockImplementation(
        (
          await vi.importActual<typeof import("$/pg/queries/dist")>(
            "$/pg/queries/dist"
          )
        ).mark_dist_notice_sent
      );
      await expect(handle_don_dist(app_db, eur_gift)).rejects.toBeInstanceOf(
        Response
      );
      await db()
        .update(dists)
        .set({ notice_claimed_at: "2000-01-01T00:00:00.000Z" })
        .where(eq(dists.id, "don-1"));
      await handle_don_dist(app_db, eur_gift);
      await handle_don_dist(app_db, eur_gift);

      expect(send_email_or_throw).toHaveBeenCalledTimes(2);
      expect(country.country_update).toHaveBeenCalledOnce();
      expect(fetch_spy).toHaveBeenCalledOnce();
    });

    test("a hooks stamp that fails every attempt is reported and thrown, and after the lease only the hooks go again", async () => {
      query_webhooks.mockResolvedValue(one_hook);
      with_metrics();
      const fetch_spy = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () => new Response("ok", { status: 200 }));
      const outage = new Error("connection terminated");
      dist_writes.mark_dist_hooks_sent.mockRejectedValue(outage);

      const run = handle_don_dist(app_db, eur_gift);
      const failed = run.then(
        () => null,
        (e: unknown) => e
      );
      await backoff_queued(run);
      await vi.advanceTimersByTimeAsync(200);
      await backoff_queued(run);
      await vi.advanceTimersByTimeAsync(1_000);
      const err = (await failed) as Error;

      expect(dist_writes.mark_dist_hooks_sent).toHaveBeenCalledTimes(3);
      expect(err.message).toMatch(/dist don-1 hooks .*unstamped/);
      expect(err.cause).toBe(outage);
      expect(report_error).toHaveBeenCalledExactlyOnceWith(err, {
        dist_id: "don-1",
      });
      expect(fetch_spy).toHaveBeenCalledOnce();

      // the claim stays held, so the redelivery waits out the lease
      vi.useRealTimers();
      dist_writes.mark_dist_hooks_sent.mockImplementation(
        (
          await vi.importActual<typeof import("$/pg/queries/dist")>(
            "$/pg/queries/dist"
          )
        ).mark_dist_hooks_sent
      );
      await expect(handle_don_dist(app_db, eur_gift)).rejects.toBeInstanceOf(
        Response
      );
      await db()
        .update(dists)
        .set({ notice_claimed_at: "2000-01-01T00:00:00.000Z" })
        .where(eq(dists.id, "don-1"));
      await handle_don_dist(app_db, eur_gift);
      await handle_don_dist(app_db, eur_gift);

      expect(send_email_or_throw).toHaveBeenCalledOnce();
      expect(country.country_update).toHaveBeenCalledOnce();
      expect(fetch_spy).toHaveBeenCalledTimes(2);
    });
  });

  test("a failed release is reported, and the mail's refusal is what the run throws", async () => {
    query_webhooks.mockResolvedValue([]);
    const refusal = new Error("550 mailbox unavailable");
    send_email_or_throw.mockRejectedValueOnce(refusal);
    const outage = new Error("connection terminated");
    dist_writes.release_dist_notice.mockRejectedValueOnce(outage);

    await expect(handle_don_dist(app_db, eur_gift)).rejects.toBe(refusal);

    expect(report_error).toHaveBeenCalledExactlyOnceWith(outage, {
      dist_id: "don-1",
      during: "dist notice release",
    });
  });

  test("a redelivery while another run holds the notice fails for a retry and sends nothing", async () => {
    query_webhooks.mockResolvedValue(one_hook);
    with_metrics();
    const fetch_spy = vi.spyOn(globalThis, "fetch");
    await claim_dist_notice("don-1", app_db);

    const busy = await handle_don_dist(app_db, eur_gift).then(
      () => null,
      (e: unknown) => e
    );

    expect(busy).toBeInstanceOf(Response);
    expect((busy as Response).status).toBe(409);
    expect(send_email_or_throw).not.toHaveBeenCalled();
    expect(country.country_update).not.toHaveBeenCalled();
    expect(fetch_spy).not.toHaveBeenCalled();
    expect(report_error).not.toHaveBeenCalled();
    expect(report_degraded).toHaveBeenCalledOnce();
  });

  test("a dist refunded before its notice runs mails, counts and posts nothing", async () => {
    query_webhooks.mockResolvedValue(one_hook);
    with_metrics();
    const fetch_spy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response("ok", { status: 200 }));
    await db()
      .update(dists)
      .set({ status: "refunded" })
      .where(eq(dists.id, "don-1"));

    await handle_don_dist(app_db, eur_gift);

    expect(send_email_or_throw).not.toHaveBeenCalled();
    expect(country.country_update).not.toHaveBeenCalled();
    expect(fetch_spy).not.toHaveBeenCalled();
  });
});

describe("handle_don_dist npo notification", () => {
  const notice_text = async (via: string, source = eur_gift.source) => {
    query_webhooks.mockResolvedValue([]);
    await handle_don_dist(app_db, { ...eur_gift, via, source });
    return render_text(send_email_or_throw.mock.calls[0]![0].node);
  };

  test.each([
    ["wire", "Donation by wire transfer"],
    ["ach", "Donation by ACH transfer"],
  ])(
    "a %s gift is named, and the notice says it isn't a payout",
    async (via, item_label) => {
      const text = await notice_text(via);
      expect(text).toContain(item_label);
      expect(text).toContain("It isn't a payout to your bank account.");
    }
  );

  test.each([
    ["stocks", undefined],
    ["ira_qcd", undefined],
    ["cheque", "partner-api"],
  ])(
    "a pledged %s gift's notice calls its date the day it was recorded",
    async (via, source) => {
      expect(await notice_text(via, source)).toContain(
        "Date recorded: 2026-09-21 10:00:00 UTC"
      );
    }
  );

  test.each([
    ["stocks", "Stocks"],
    ["ira_qcd", "IRA / QCD"],
  ])(
    "a %s gift names itself as %j instead of an online donation",
    async (via, label) => {
      const text = await notice_text(via);
      expect(text).toContain(`Item: ${label}`);
      expect(text).not.toContain("Online donation");
      expect(text).toContain("no goods or services were provided");
    }
  );

  test("a card gift's notice gives its amount, id and settlement date, and mentions no payout", async () => {
    const text = await notice_text("stripe:card");
    expect(text).toMatch(/Quantity: 100 EUR\s+approx\. 108\.50 USD/);
    expect(text).toContain("Transaction ID: don-1");
    expect(text).toContain("Transaction date: 2026-09-21 10:00:00 UTC");
    expect(text).toContain("Online donation");
    expect(text).toContain("no goods or services were provided");
    expect(text).toMatch(/^Full name: Ada Lovelace$/m);
    expect(text).not.toContain("payout");
  });

  test.each([
    [{ name: "  Mary Ann Van Dyke  " }, "Mary", "Mary Ann Van Dyke"],
    [{ name: "   " }, "Anonymous", "Anonymous"],
    [undefined, "Anonymous", "Anonymous"],
  ])(
    "normalizes donor %o to first name %j and full name %j",
    async (from, expected_first, expected_full) => {
      query_webhooks.mockResolvedValue([]);
      await handle_don_dist(app_db, { ...eur_gift, from });

      const mail = send_email_or_throw.mock.calls[0]![0];
      expect(mail.node.props.from).toMatchObject({
        first_name: expected_first,
        full_name: expected_full,
      });
      const text = await render_text(mail.node);
      expect(text).toMatch(new RegExp(`^Full name: ${expected_full}$`, "m"));
    }
  );

  test.each([
    [0.000033335, "0.00003333 BTC", "1.67 USD"],
    [0.0000166675, "0.00001667 BTC", "0.83 USD"],
  ] as const)(
    "a direct Bitcoin notice shows the contribution allocated to this distribution (%s)",
    async (input, coin, usd) => {
      const upusd = 0.000033335 / 1.665;
      const date = eur_gift.date_created;
      const npo = (await seed_npo(db(), {
        registration_number: "EIN-DIRECT",
      }))!;
      await db()
        .update(donations)
        .set({
          currency: "BTC",
          via: "crypto:btc",
          upusd,
          amount_base: 0.000166675,
          amount_tip: 0.000033335,
        })
        .where(eq(donations.id, "don-1"));
      const type_tip = {
        denom: "BTC",
        input,
        input_usd: input / upusd,
        pf: 0,
        fa_excess: 0,
      };
      await db()
        .insert(rev_logs)
        .values({
          id: "rev-direct",
          date,
          donation_id: "don-1",
          npo_id: npo.id,
          npo_name: npo.name,
          type: "tip",
          gross: input / upusd,
          commission: 0,
          revenue: input / upusd,
          status: "final",
          type_tip,
        });
      await handle_tip_received({
        id: "rev-direct",
        date,
        npo_id: npo.id,
        npo_name: npo.name,
        is_recurring: false,
        type_tip,
      });
      const text = await render_text(
        send_email_or_throw.mock.calls[0]![0].node
      );
      expect(text).toContain(coin);
      expect(text).toContain(usd);
    }
  );

  test.each([
    {
      ...bitcoin_arrival,
      via: "crypto:btc",
      gift_text: /Quantity: 0\.00019992 BTC\s+approx\. 10\.04 USD/,
      tip_text: /Amount: 0\.00003006 BTC\s+approx\. 1\.51 USD/,
    },
    {
      currency: "BTC",
      via: "crypto:btc",
      upusd: 0.00023238 / 11.5,
      base: (0.00023238 * 10) / 11.5,
      tip: (0.00023238 * 1.5) / 11.5,
      fee: 0,
      amount: {
        gift: 1000,
        gift_fee_cover: 0,
        contribution: 150,
        contribution_fee_cover: 0,
      },
      gift_text: /Quantity: 0\.00020206 BTC\s+approx\. 10\.00 USD/,
      tip_text: /Amount: 0\.00003032 BTC\s+approx\. 1\.50 USD/,
    },
    {
      currency: "BTC",
      via: "crypto:btc",
      upusd: 0.0000202425,
      base: 0.000199992543554007,
      tip: 0.000029958397212544,
      fee: 0.000002429059233449,
      amount: {
        gift: 988,
        gift_fee_cover: 10,
        contribution: 148,
        contribution_fee_cover: 2,
      },
      gift_text: /Quantity: 0\.00019999 BTC\s+approx\. 9\.88 USD/,
      tip_text: /Amount: 0\.00002995 BTC\s+approx\. 1\.48 USD/,
    },
    {
      currency: "JPY",
      via: "stripe:card",
      upusd: 1 / 0.00674,
      base: 1000,
      tip: 150,
      fee: 35,
      amount: {
        gift: 1000,
        gift_fee_cover: 30,
        contribution: 150,
        contribution_fee_cover: 5,
      },
      gift_text: /Quantity: 1000 JPY\s+approx\. 6\.75 USD/,
      tip_text: /Amount: 150 JPY\s+approx\. 1\.01 USD/,
    },
  ])(
    "hosted $currency notices for $base match checkout while the hook keeps the distribution amounts",
    async (payment) => {
      const {
        currency,
        via,
        upusd,
        base,
        tip,
        fee,
        amount,
        gift_text,
        tip_text,
      } = payment;
      const npo = (await seed_npo(db(), {
        registration_number: "EIN-DIST-HOSTED",
      }))!;
      query_webhooks.mockResolvedValue([
        {
          id: "hook-hosted",
          npo_id: npo.id,
          url: "https://hooks.zapier.com/hooks/1",
        },
      ]);
      const fetch_spy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(new Response("ok"));
      const date = "2026-12-26T14:48:00.000Z";
      const type_tip = {
        denom: currency,
        input: tip,
        input_usd: tip / upusd,
        pf: 0,
        fa_excess: 0,
      };
      const crypto = currency === "BTC";
      await db().insert(donations).values({
        id: "don-hosted",
        upusd,
        status: "settled",
        amount_base: base,
        amount_tip: tip,
        amount_fee_allowance: fee,
        currency,
        frequency: "one-time",
        source: "partner-api",
        via,
      });
      await db()
        .insert(dists)
        .values({
          id: "dist-hosted",
          donation_id: "don-hosted",
          to_id: npo.id,
          status: "settled",
          date_created: date,
          amount: base,
          amount_usd: base / upusd,
          amount_denom: currency,
        });
      await db()
        .insert(rev_logs)
        .values({
          id: "rev-hosted-tip",
          date,
          donation_id: "dist-hosted",
          npo_id: npo.id,
          npo_name: npo.name,
          type: "tip",
          gross: tip / upusd,
          commission: 0,
          revenue: tip / upusd,
          status: "final",
          type_tip,
        });
      await seed_partner(db(), {
        npo_id: npo.id,
        donation_id: "don-hosted",
        method: crypto ? "crypto" : "card",
        currency: crypto ? "USD" : currency,
        amount: "quote" in payment ? payment.quote : amount,
        arrival: crypto
          ? {
              coin: currency,
              coin_amount: "0.00023238",
              valued_by: "arrival_rate",
              repeat_of: null,
              amount,
            }
          : undefined,
      });
      await handle_don_dist(app_db, {
        ...eur_gift,
        id: "dist-hosted",
        to_id: npo.id,
        to_name: npo.name,
        amount: base,
        amount_usd: base / upusd,
        amount_denom: currency,
        via,
        source: "partner-api",
      });
      await handle_tip_received({
        id: "rev-hosted-tip",
        date,
        npo_id: npo.id,
        npo_name: npo.name,
        is_recurring: false,
        type_tip,
      });
      expect(fetch_spy).toHaveBeenCalledOnce();
      const body = JSON.parse(String(fetch_spy.mock.calls[0]![1]?.body));
      expect(body).toMatchObject({
        amount: base,
        amount_usd: base / upusd,
        currency,
      });
      const [notice, staff] = send_email_or_throw.mock.calls;
      expect(await render_text(notice![0].node)).toMatch(gift_text);
      expect(await render_text(staff![0].node)).toMatch(tip_text);
    }
  );
});
