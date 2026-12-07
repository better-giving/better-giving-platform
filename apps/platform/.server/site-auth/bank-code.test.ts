import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { seed_npo } from "#/__tests__/fixtures/funds";
import type { DbOrTx } from "../pg/queries/helpers";
import {
  hosted_sites,
  site_bank_codes,
  site_sessions,
} from "../pg/schema/hosted-sites";
import { npos } from "../pg/schema/npo";
import { create_test_db, type TestDb } from "../pg/test-utils/pglite";
import {
  CODE_TTL_MS,
  consume_unlock,
  is_unlocked,
  MAX_WRONG,
  RESEND_MS,
  send_code,
  step_of,
  UNLOCK_MS,
  verify_code,
} from "./bank-code";

const as_db = (x: unknown) => x as DbOrTx;
let t: TestDb;
let sid: string;
let sent: string[];
const T0 = new Date("2026-12-07T12:00:00Z");
const at = (ms: number) => new Date(T0.getTime() + ms);

beforeAll(async () => {
  t = await create_test_db();
}, 30_000);
afterAll(async () => {
  await t?.client.close();
});

beforeEach(async () => {
  await t.db.delete(site_bank_codes);
  await t.db.delete(site_sessions);
  await t.db.delete(hosted_sites);
  await t.db.delete(npos);
  const npo = await seed_npo(t.db, { slug: "l", registration_number: "EIN-C" });
  sid = createHash("sha256").update("tok").digest("hex");
  await t.db.insert(site_sessions).values({
    id: sid,
    npo_id: npo.id,
    email: "ada@l.test",
    expires_at: at(12 * 3_600_000).toISOString(),
  });
  sent = [];
});

const send = (now = T0) =>
  send_code(as_db(t.db), {
    session_id: sid,
    now,
    mail: async (code) => {
      sent.push(code);
    },
  });
const verify = (code: string, now = T0) =>
  verify_code(as_db(t.db), { session_id: sid, code, now });
const wrong_of = (code: string) => (code === "000000" ? "111111" : "000000");

describe("sending a code", () => {
  test("emails six digits and stores no code", async () => {
    expect(await send()).toEqual({ sent: true, wait_s: 30 });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/^\d{6}$/);
    const rows = await t.db.select().from(site_bank_codes);
    expect(JSON.stringify(rows)).not.toContain(sent[0]);
  });

  test("a second code inside thirty seconds is refused with the seconds left; at thirty it goes", async () => {
    await send();
    expect(await send(at(10_000))).toEqual({ sent: false, wait_s: 20 });
    expect(await send(at(RESEND_MS - 1))).toMatchObject({ sent: false });
    expect(sent).toHaveLength(1);
    expect(await send(at(RESEND_MS))).toMatchObject({ sent: true });
    expect(sent).toHaveLength(2);
  });

  test("two sends at once make one code", async () => {
    const [a, b] = await Promise.all([send(), send()]);
    expect([a.sent, b.sent].sort()).toEqual([false, true]);
    expect(sent).toHaveLength(1);
  });
});

describe("checking a code", () => {
  test("the right code opens the form", async () => {
    await send();
    expect(await verify(sent[0], at(1000))).toEqual({ state: "ok" });
    expect(await is_unlocked(as_db(t.db), sid, at(2000))).toBe(true);
  });

  test("a wrong code says so and counts down the tries", async () => {
    await send();
    expect(await verify(wrong_of(sent[0]))).toEqual({
      state: "wrong",
      tries_left: 4,
    });
    expect(await verify(wrong_of(sent[0]))).toEqual({
      state: "wrong",
      tries_left: 3,
    });
    expect(await is_unlocked(as_db(t.db), sid)).toBe(false);
  });

  test("the fifth wrong code kills that code: the right one no longer works", async () => {
    await send();
    for (let i = 1; i < MAX_WRONG; i++) await verify(wrong_of(sent[0]));
    expect(await verify(wrong_of(sent[0]))).toEqual({ state: "too_many" });
    expect(await verify(sent[0])).toEqual({ state: "too_many" });
    expect(await is_unlocked(as_db(t.db), sid, at(1000))).toBe(false);
    expect((await step_of(as_db(t.db), sid, at(1000))).state).toBe("too_many");
    // a new code, once the wait is over, starts clean
    await send(at(RESEND_MS));
    expect(await verify(sent[1], at(RESEND_MS + 1000))).toEqual({
      state: "ok",
    });
  });

  test("many wrong codes at once count to five and no further, and the right code loses", async () => {
    await send();
    const wrongs = Array.from({ length: 12 }, () => verify(wrong_of(sent[0])));
    const right = verify(sent[0]);
    await Promise.all([...wrongs, right]);
    const [row] = await t.db.select().from(site_bank_codes);
    expect(row.wrong_tries).toBeLessThanOrEqual(MAX_WRONG);
    // however the race fell, never five wrong tries and an open form together
    if (row.wrong_tries >= MAX_WRONG) expect(row.verified_at).toBeNull();
  });

  test("a code is good for ten minutes and not a second more; an expired one is no use", async () => {
    await send();
    expect(await verify(sent[0], at(CODE_TTL_MS - 1000))).toEqual({
      state: "ok",
    });
    await t.db.delete(site_bank_codes);
    await send();
    expect(await verify(sent[0], at(CODE_TTL_MS))).toEqual({
      state: "expired",
    });
    expect(await is_unlocked(as_db(t.db), sid, at(CODE_TTL_MS))).toBe(false);
  });

  test("once a code has opened the form it answers only to itself", async () => {
    await send();
    await verify(sent[0]);
    expect(await verify(sent[0], at(1000))).toEqual({ state: "ok" });
    expect(await verify(wrong_of(sent[0]), at(1000))).toEqual({
      state: "none",
    });
  });

  test("a code that was used is spent: it is not in hand, and typing it asks for a new one", async () => {
    await send();
    await verify(sent[0]);
    await consume_unlock(as_db(t.db), sid, at(1000));
    expect((await step_of(as_db(t.db), sid, at(2000))).live).toBe(false);
    expect(await verify(sent[0], at(2000))).toEqual({ state: "expired" });
  });

  test("the stored hash is keyed: the same id and code do not hash to a bare sha-256", async () => {
    await send();
    const [row] = await t.db.select().from(site_bank_codes);
    const bare = createHash("sha256")
      .update(`${row.id}:${sent[0]}`)
      .digest("hex");
    expect(row.code_hash).not.toBe(bare);
  });

  test("no code sent yet", async () => {
    expect(await verify("123456")).toEqual({ state: "none" });
  });

  test("only the session's own code counts", async () => {
    await send();
    const other = createHash("sha256").update("other").digest("hex");
    const [s] = await t.db.select().from(site_sessions);
    await t.db.insert(site_sessions).values({ ...s, id: other });
    expect(
      await verify_code(as_db(t.db), {
        session_id: other,
        code: sent[0],
        now: T0,
      })
    ).toEqual({ state: "none" });
  });
});

describe("one change per code", () => {
  test("the open form is spent once, and a second change needs a new code", async () => {
    await send();
    await verify(sent[0]);
    expect(await consume_unlock(as_db(t.db), sid, at(1000))).toBe(true);
    expect(await consume_unlock(as_db(t.db), sid, at(1000))).toBe(false);
    expect(await is_unlocked(as_db(t.db), sid, at(1000))).toBe(false);
  });

  test("two changes at once spend it once", async () => {
    await send();
    await verify(sent[0]);
    const results = await Promise.all([
      consume_unlock(as_db(t.db), sid, at(1000)),
      consume_unlock(as_db(t.db), sid, at(1000)),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  test("with no verified code, nothing is spent", async () => {
    await send();
    expect(await consume_unlock(as_db(t.db), sid, at(1000))).toBe(false);
  });

  test("an unspent open form closes after thirty minutes", async () => {
    await send();
    await verify(sent[0]);
    expect(await is_unlocked(as_db(t.db), sid, at(UNLOCK_MS - 1000))).toBe(
      true
    );
    expect(await is_unlocked(as_db(t.db), sid, at(UNLOCK_MS + 1000))).toBe(
      false
    );
    expect(await consume_unlock(as_db(t.db), sid, at(UNLOCK_MS + 1000))).toBe(
      false
    );
  });

  test("the codes go with the session", async () => {
    await send();
    await t.db.delete(site_sessions).where(eq(site_sessions.id, sid));
    expect(await t.db.select().from(site_bank_codes)).toHaveLength(0);
  });
});

describe("what the page shows", () => {
  test("a fresh session asks; a recent send shows the wait", async () => {
    expect(await step_of(as_db(t.db), sid, T0)).toEqual({
      state: "ask",
      live: false,
      wait_s: 0,
    });
    await send();
    expect(await step_of(as_db(t.db), sid, at(6000))).toEqual({
      state: "ask",
      live: true,
      wait_s: 24,
    });
  });
});
