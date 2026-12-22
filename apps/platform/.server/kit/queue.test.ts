import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/** the producer's two seams: the QUEUE bindings, and the dedupe
 * table, kept in memory with the same claim rule as the sql */
const cf = vi.hoisted(() => ({
  sent: [] as { name: string; body: any; options: any }[],
  claims: new Map<string, number>(),
  fail_send: false,
}));

vi.mock("../env", () => ({
  app: { slug: "bg" },
  base_url: "https://app.test",
  stage: "test",
}));
vi.mock("../cloudflare", () => ({
  worker_bindings: () =>
    Object.fromEntries(
      ["QUEUE", "QUEUE_DLQ"].map((name) => [
        name,
        {
          async send(body: unknown, options: unknown) {
            if (cf.fail_send) throw new Error("queue down");
            cf.sent.push({ name, body, options });
          },
        },
      ])
    ),
}));
vi.mock("../pg/queries/queue-dedupe", () => ({
  START_WINDOW_MS: 30 * 24 * 60 * 60 * 1000,
  queue_send_once: async (
    key: string,
    window_ms: number,
    send: () => Promise<void>
  ) => {
    const at = cf.claims.get(key);
    if (at !== undefined && Date.now() - at < window_ms) return false;
    await send();
    cf.claims.set(key, Date.now());
    return true;
  },
  queue_dedupe_sweep: async () => 0,
}));

const { enqueue, enqueue_daily, schedule, don_dist, DEDUPE_WINDOW_MS } =
  await import("./queue");
const { dedupe_key } = await import("./queue-cf");
const { KINDS, msg } = await import("@/queue/registry");

afterEach(() => {
  cf.sent.length = 0;
  cf.claims.clear();
  cf.fail_send = false;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("enqueue_daily", () => {
  test("sends a key once a day, however far apart its repeats", async () => {
    vi.useFakeTimers();
    const notice = msg("tip-received", { id: "t1" } as never);

    await enqueue_daily(notice);
    vi.advanceTimersByTime(23 * 60 * 60 * 1000);
    await enqueue_daily(notice);
    expect(cf.sent).toHaveLength(1);

    vi.advanceTimersByTime(60 * 60 * 1000);
    await enqueue_daily(notice);
    expect(cf.sent).toHaveLength(2);
  });
});

describe("enqueue", () => {
  beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    // queue sends go through the QUEUE binding, never over fetch
    vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("unexpected fetch")
    );
  });
  afterEach(() => {
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  // fixture wide enough for every dedupe recipe
  const payload = {
    id: "x1",
    npo_id: 7,
    to_id: 7,
    dist_id: "dist-1",
    fund_id: "f1",
    creator_id: "u1",
    invitee: "x@y.z",
    sent_at: "2026-10-02T12:30:45.678Z",
    date_created: "2026-01-02T03:04:05Z",
    order_id: "O-1",
    status: "02",
    updated_at: "2026-09-01T10:20:30.456Z",
    cancelled_at: "2026-10-02T12:30:45.678Z",
  };

  test("every kind is one envelope on QUEUE, with no outbound fetch", async () => {
    await enqueue(...KINDS.map((k) => msg(k, payload as never)));

    expect(cf.sent.map((s) => s.name)).toEqual(KINDS.map(() => "QUEUE"));
    expect(cf.sent.map((s) => s.body.kind)).toEqual(KINDS);
  });
});

describe("the queue producer", () => {
  const notice = (id: string) =>
    msg("fiat-notice", { id, alert: { from: "t", title: "x" } });

  beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    // queue sends go through the QUEUE binding, never over fetch
    vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("unexpected fetch")
    );
  });
  afterEach(() => {
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test("enqueue puts one envelope per message on QUEUE, with no delay", async () => {
    await enqueue(notice("e1"), notice("e2"));

    expect(cf.sent.map((s) => s.name)).toEqual(["QUEUE", "QUEUE"]);
    expect(cf.sent[0]?.body).toEqual({
      kind: "fiat-notice",
      payload: { id: "e1", alert: { from: "t", title: "x" } },
    });
    expect(cf.sent[0]?.options).toEqual({ contentType: "json" });
  });

  test("a repeat of a dedupe key inside the window is dropped, past it sends again", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-01-01T00:00:00Z"));

    await enqueue(notice("e1"));
    await enqueue(notice("e1"), notice("e2"));
    expect(cf.sent.map((s) => (s.body.payload as { id: string }).id)).toEqual([
      "e1",
      "e2",
    ]);

    vi.setSystemTime(Date.now() + DEDUPE_WINDOW_MS + 1);
    await enqueue(notice("e1"));
    expect(cf.sent).toHaveLength(3);
  });

  test("retry sends after a rejected push without a cleanup query", async () => {
    cf.fail_send = true;
    await expect(enqueue(notice("e1"))).rejects.toThrow("queue down");

    cf.fail_send = false;
    await enqueue(notice("e1"));

    expect(cf.sent).toHaveLength(1);
  });

  test("enqueue never delays, even a kind that declares one", async () => {
    await enqueue(
      msg("paypal-order-capture", { order_id: "O-1", don_id: "d1" })
    );

    expect(cf.sent[0]?.options).toEqual({ contentType: "json" });
  });

  test("the dedupe table holds a hash, never an email in a key", async () => {
    await enqueue(
      msg("invite-email", {
        invitee: "x@y.z",
        invitee_first_name: "X",
        invitor: "a@b.c",
        npo_id: 7,
        npo_name: "n",
        sent_at: "2026-10-02T12:30:45.678Z",
      })
    );

    const [key] = [...cf.claims.keys()];
    expect(key).toMatch(/^[0-9a-f]{64}$/);
  });

  test("schedule sends with the kind's delay as delaySeconds", async () => {
    await schedule(
      msg("paypal-order-capture", { order_id: "O-1", don_id: "d1" })
    );

    expect(cf.sent[0]?.options).toEqual({
      contentType: "json",
      delaySeconds: 5 * 60,
    });
    expect(cf.sent[0]?.body).not.toHaveProperty("not_before");
  });

  test("the grant payment reaches the queue with a full day of delay", async () => {
    const { submit_tick, tick, allowed } =
      await import("../../workers/cron-tick");
    const at = Date.UTC(2026, 11, 31);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at);
    await submit_tick("grants-execute", at);
    expect(cf.sent).toEqual([
      {
        name: "QUEUE",
        body: { kind: "cron-tick", payload: { job: "grants-execute", at } },
        options: { contentType: "json", delaySeconds: 86400 },
      },
    ]);
    const payment = tick(cf.sent[0]?.body.payload);
    if (!payment) throw new Error("invalid payment envelope");
    vi.setSystemTime(at + 86399999);
    expect(allowed(payment)).toBe(false);
    vi.setSystemTime(at + 86400000);
    expect(allowed(payment)).toBe(true);
  });

  test("a delay past queues' 24 hours goes with the longest hop and its due time", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-01-01T00:00:00Z"));

    await schedule(msg("don-match-chase", { id: "d1" }));

    const three_days = 3 * 24 * 60 * 60;
    expect(cf.sent[0]?.options.delaySeconds).toBe(24 * 60 * 60);
    expect(cf.sent[0]?.body.not_before).toBe(Date.now() + three_days * 1000);
  });

  test("an oversize message is refused before the send and its key is returned", async () => {
    const big = msg("fiat-notice", {
      id: "e1",
      alert: { from: "t", title: "x".repeat(130_000) },
    });

    await expect(enqueue(big)).rejects.toThrow(/over the limit/);
    expect(cf.sent).toEqual([]);
    expect(cf.claims.size).toBe(0);
  });

  test("don_dist sends the npo's split as an npo-don-dist envelope, deduped on its sttl and npo", async () => {
    const dest = { id: 7, sttl: { id: "s1" }, prnt: { id: "d1" }, name: "npo" };

    await don_dist([dest]);
    await don_dist([dest]);

    expect(cf.sent).toHaveLength(1);
    expect(cf.sent[0]?.body).toEqual({ kind: "npo-don-dist", payload: dest });
    expect([...cf.claims.keys()]).toEqual([await dedupe_key("s1_7")]);
  });
});
