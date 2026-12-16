import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const qstash_env = vi.hoisted(() => ({
  current_signing_key: "sig_current" as string | undefined,
  next_signing_key: "sig_next" as string | undefined,
}));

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
  qstash: qstash_env,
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

const {
  receiver,
  verify_qstash,
  enqueue,
  schedule,
  don_dist,
  DEDUPE_WINDOW_MS,
} = await import("./queue");
const { dedupe_key } = await import("./queue-cf");
const { KINDS, msg } = await import("@/queue/registry");

const TARGET_URL = "https://app.test/api/cron/grants";

const signed = (signature: string, body = "{}") =>
  new Request(TARGET_URL, {
    method: "POST",
    headers: { "upstash-signature": signature },
    body,
  });

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const b64url_json = (v: unknown) =>
  b64url(new TextEncoder().encode(JSON.stringify(v)));

/** the HS256 jwt qstash sends: issuer, url as subject, sha256 of the body */
async function qstash_signature(key: string, body: string) {
  const enc = new TextEncoder();
  const body_hash = new Uint8Array(
    await crypto.subtle.digest("SHA-256", enc.encode(body))
  );
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64url_json({ alg: "HS256", typ: "JWT" })}.${b64url_json({
    iss: "Upstash",
    sub: TARGET_URL,
    iat: now,
    nbf: now,
    exp: now + 300,
    body: b64url(body_hash),
  })}`;
  const hmac = await crypto.subtle.importKey(
    "raw",
    enc.encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", hmac, enc.encode(unsigned));
  return `${unsigned}.${b64url(new Uint8Array(sig))}`;
}

afterEach(() => {
  qstash_env.current_signing_key = "sig_current";
  qstash_env.next_signing_key = "sig_next";
  cf.sent.length = 0;
  cf.claims.clear();
  cf.fail_send = false;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("verify_qstash", () => {
  test("answers a junk signature 401, not a thrown error", async () => {
    const res = await verify_qstash(signed("x")).catch((e: unknown) => e);

    expect(res).toBeInstanceOf(Response);
    expect((res as Response).status).toBe(401);
  });

  test("answers a verify that resolves false 401", async () => {
    // 2.10.1 only throws, but its type is Promise<boolean>
    vi.spyOn(receiver, "verify").mockResolvedValueOnce(false);

    const res = await verify_qstash(signed("x")).catch((e: unknown) => e);

    expect((res as Response).status).toBe(401);
  });

  test("answers a missing signature 401", async () => {
    const res = await verify_qstash(
      new Request("https://app.test/api/cron/grants", { method: "POST" })
    ).catch((e: unknown) => e);

    expect((res as Response).status).toBe(401);
  });

  test("returns the body of a message signed with the current key", async () => {
    const body = '{"id":"don-1"}';
    const signature = await qstash_signature("sig_current", body);

    expect(await verify_qstash(signed(signature, body))).toBe(body);
  });

  test("lets a missing-signing-keys error through as a 500, not a 401", async () => {
    qstash_env.current_signing_key = undefined;
    qstash_env.next_signing_key = undefined;
    // the receiver also falls back to these before giving up
    vi.stubEnv("QSTASH_CURRENT_SIGNING_KEY", "");
    vi.stubEnv("QSTASH_NEXT_SIGNING_KEY", "");
    vi.resetModules();
    const { verify_qstash: unkeyed } = await import("./queue");

    const res = await unkeyed(signed("x")).catch((e: unknown) => e);

    expect(res).toBeInstanceOf(Error);
    expect(String(res)).toMatch(/No signing keys/);
  });
});

describe("enqueue", () => {
  beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    // a send to qstash would reach fetch
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("qstash used"));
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

  test("every kind is one envelope on QUEUE, and nothing goes to qstash", async () => {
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
    // a send to qstash would reach fetch
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("qstash used"));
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
