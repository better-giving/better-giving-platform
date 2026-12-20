import { eq, sql } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import type { DbOrTx } from "../pg/queries/helpers";
import { user } from "../pg/schema/auth";
import { npos } from "../pg/schema/npo";
import {
  partner_webhook_deliveries as deliveries,
  partner_webhook_endpoints as endpoints,
  partner_events,
  partner_keys,
  partner_tenants,
} from "../pg/schema/partner";
import { create_test_db, type TestDb } from "../pg/test-utils/pglite";
import { EVENT_TYPES } from "./event-types";
import { seal } from "./keys";
import { expire } from "./webhook-deliveries";
import {
  create_endpoint,
  get_endpoint,
  list_endpoints,
  load,
  MAX_ENDPOINTS,
  pause_endpoint,
  remove_endpoint,
  resume_endpoint,
  rotate_endpoint,
  secrets_of,
  update_endpoint,
} from "./webhook-endpoints";
import { insert_event, seed_tenant, shown_last4 } from "./webhook-test-utils";

let t: TestDb;
const db = () => t.db as unknown as DbOrTx;

beforeAll(async () => {
  t = await create_test_db();
}, 30_000);

afterAll(async () => {
  await t?.client.close();
});

beforeEach(async () => {
  await t.db.delete(partner_events);
  await t.db.delete(endpoints);
  await t.db.delete(partner_keys);
  await t.db.delete(partner_tenants);
  await t.db.delete(npos);
  await t.db.delete(user);
});

let n = 0;
const tenant = () => seed_tenant(t, ++n);
const URL_A = "https://hooks.example.org/in";

/** an endpoint made 120 days ago, before every event a test writes, unless
 * `old` is false */
const made = async (npo: number, url = URL_A, old = true) => {
  const r = await create_endpoint(db(), { npo_id: npo, url });
  if (!r.ok) throw new Error("create failed");
  if (old) {
    await t.db
      .update(endpoints)
      .set({ created_at: sql`now() - interval '120 days'` })
      .where(eq(endpoints.id, r.endpoint.id));
  }
  return r;
};

const set_state = (id: string, state: "enabled" | "paused" | "disabled") =>
  t.db.update(endpoints).set({ state }).where(eq(endpoints.id, id));

describe("create_endpoint", () => {
  test("answers the endpoint awaiting its test, every event type, and the secret once", async () => {
    const npo = await tenant();
    const r = await made(npo);

    expect(r.secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    expect(r.endpoint).toMatchObject({
      url: URL_A,
      state: "awaiting_test",
      test_required: true,
      types: [...EVENT_TYPES],
      consecutive_failures: 0,
      last4: shown_last4(r.secret),
    });
    expect(r.endpoint.types).toHaveLength(EVENT_TYPES.length);
    expect(JSON.stringify(r.endpoint)).not.toContain(r.secret);
    expect(r.endpoint).not.toHaveProperty("previous_last4");
  });

  test("seals the secret: the column is never the plaintext", async () => {
    const npo = await tenant();
    const r = await made(npo);
    const [row] = await t.db.select().from(endpoints);
    expect(row.secret_sealed).not.toContain(r.secret.slice(6));
    expect(secrets_of({ ...row, overlap: false })).toEqual([r.secret]);
  });

  test("takes the types it is given", async () => {
    const npo = await tenant();
    const r = await create_endpoint(db(), {
      npo_id: npo,
      url: URL_A,
      types: ["payout.settled"],
    });
    expect(r.ok && r.endpoint.types).toEqual(["payout.settled"]);
  });

  test("stops at three per nonprofit, counting paused and disabled ones, and answers the count", async () => {
    const npo = await tenant();
    const a = await made(npo, "https://a.example.org/in");
    const b = await made(npo, "https://b.example.org/in");
    await made(npo, "https://c.example.org/in");
    await set_state(a.endpoint.id, "paused");
    await set_state(b.endpoint.id, "disabled");

    const r = await create_endpoint(db(), {
      npo_id: npo,
      url: "https://d.example.org/in",
    });

    expect(MAX_ENDPOINTS).toBe(3);
    expect(r).toEqual({ ok: false, code: "endpoint_limit", count: 3 });
    expect(await list_endpoints(db(), npo)).toHaveLength(3);
  });

  test("two creates racing for the last place leave three, not four (pglite serialises them: the lock itself is not proven here)", async () => {
    const npo = await tenant();
    await made(npo, "https://a.example.org/in");
    await made(npo, "https://b.example.org/in");
    const both = await Promise.all(
      ["c", "d"].map((h) =>
        create_endpoint(db(), {
          npo_id: npo,
          url: `https://${h}.example.org/in`,
        })
      )
    );
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(await list_endpoints(db(), npo)).toHaveLength(3);
  });

  test("another nonprofit's endpoints do not count against the cap", async () => {
    const a = await tenant();
    const b = await tenant();
    for (const h of ["a", "b", "c"]) {
      await made(a, `https://${h}.example.org/in`);
    }
    expect((await create_endpoint(db(), { npo_id: b, url: URL_A })).ok).toBe(
      true
    );
  });

  test("a url that is not https on a public host is refused, and nothing is written", async () => {
    const npo = await tenant();
    for (const url of [
      "http://hooks.example.org/in",
      "https://10.0.0.1/in",
      "https://localhost/in",
      "https://hooks.example.org:8443/in",
    ]) {
      const r = await create_endpoint(db(), { npo_id: npo, url });
      expect(r).toMatchObject({ ok: false, code: "invalid_url" });
    }
    expect(await list_endpoints(db(), npo)).toEqual([]);
  });
});

describe("the last four characters shown", () => {
  // a secret is `whsec_` and 44 base64 characters: 43, then the `=` padding
  const body = "A".repeat(39);
  const view_with = async (npo: number, id: string, secret: string) => {
    await t.db
      .update(endpoints)
      .set({ secret_sealed: seal(secret) })
      .where(eq(endpoints.id, id));
    return (await get_endpoint(db(), npo, id))!;
  };

  test("are the secret as delivered without the padding, `+` and `/` as they are", async () => {
    const npo = await tenant();
    const { endpoint } = await made(npo);
    // ...Zq0= shows as "XZq0": four real characters, not three and a pad
    const padded = await view_with(npo, endpoint.id, `whsec_${body}XZq0=`);
    expect(padded.last4).toBe("XZq0");
    // `+` and `/` are real characters of the value a partner copied
    const symbols = await view_with(npo, endpoint.id, `whsec_${body}ab+/=`);
    expect(symbols.last4).toBe("ab+/");
    const slash = await view_with(npo, endpoint.id, `whsec_${body}/x+y`);
    expect(slash.last4).toBe("/x+y");
    // an unpadded secret shows its own last four
    const bare = await view_with(npo, endpoint.id, `whsec_${body}wxyz`);
    expect(bare.last4).toBe("wxyz");
  });

  test("the previous secret during an overlap is shown the same way", async () => {
    const npo = await tenant();
    const { endpoint } = await made(npo);
    await t.db
      .update(endpoints)
      .set({
        secret_sealed: seal(`whsec_${body}XZq0=`),
        previous_secret_sealed: seal(`whsec_${body}Qr+9=`),
        previous_secret_until: sql`now() + interval '1 hour'`,
      })
      .where(eq(endpoints.id, endpoint.id));
    const v = await get_endpoint(db(), npo, endpoint.id);
    expect(v).toMatchObject({ last4: "XZq0", previous_last4: "Qr+9" });
  });

  test("the stored secret and what signs are unchanged", async () => {
    const npo = await tenant();
    const r = await made(npo);
    const row = (await load(db(), npo, r.endpoint.id))!;
    expect(secrets_of(row)).toEqual([r.secret]);
    expect(r.secret).toMatch(/=$/);
  });
});

describe("reads", () => {
  test("list and get never carry a secret, and only the key's own nonprofit's endpoints", async () => {
    const mine = await tenant();
    const theirs = await tenant();
    const a = await made(mine);
    const b = await made(theirs);

    const list = await list_endpoints(db(), mine);
    expect(list.map((e) => e.id)).toEqual([a.endpoint.id]);
    expect(JSON.stringify(list)).not.toContain(a.secret);
    expect(await get_endpoint(db(), mine, a.endpoint.id)).toMatchObject({
      id: a.endpoint.id,
      last4: shown_last4(a.secret),
    });
    // another nonprofit's id is the same as no id
    expect(await get_endpoint(db(), mine, b.endpoint.id)).toBeNull();
    expect(await get_endpoint(db(), mine, "not-a-uuid")).toBeNull();
    expect(
      await get_endpoint(db(), mine, "00000000-0000-4000-8000-000000000000")
    ).toBeNull();
  });
});

describe("update_endpoint", () => {
  test("a changed url returns an enabled endpoint to awaiting_test and clears its failures", async () => {
    const npo = await tenant();
    const { endpoint } = await made(npo);
    await t.db
      .update(endpoints)
      .set({ state: "enabled", consecutive_failures: 5 })
      .where(eq(endpoints.id, endpoint.id));

    const r = await update_endpoint(db(), npo, endpoint.id, {
      url: "https://new.example.org/in",
    });

    expect(r).toMatchObject({
      ok: true,
      endpoint: {
        url: "https://new.example.org/in",
        state: "awaiting_test",
        test_required: true,
        consecutive_failures: 0,
      },
    });
  });

  test("event types alone change nothing else", async () => {
    const npo = await tenant();
    const { endpoint } = await made(npo);
    await set_state(endpoint.id, "enabled");

    const r = await update_endpoint(db(), npo, endpoint.id, {
      types: ["payout.settled", "payout.returned"],
    });

    expect(r).toMatchObject({
      ok: true,
      endpoint: {
        state: "enabled",
        test_required: false,
        types: ["payout.settled", "payout.returned"],
        url: URL_A,
      },
    });
  });

  test("narrowing the types ends the retries of the types dropped, and keeps the rest", async () => {
    const npo = await tenant();
    const { endpoint } = await made(npo);
    await set_state(endpoint.id, "enabled");
    const rows = [
      ["evt_keep", "payment.settled", "retrying"],
      ["evt_drop", "payout.settled", "retrying"],
      ["evt_done", "payout.settled", "delivered"],
    ] as const;
    await t.db.insert(deliveries).values(
      rows.map(([event_id, event_type, result]) => ({
        endpoint_id: endpoint.id,
        event_id,
        event_type,
        result,
        next_attempt_at: result === "retrying" ? sql`now()` : null,
      }))
    );

    await update_endpoint(db(), npo, endpoint.id, {
      types: ["payment.settled"],
    });

    const by = Object.fromEntries(
      (await t.db.select().from(deliveries)).map((d) => [d.event_id, d])
    );
    expect(by.evt_keep.result).toBe("retrying");
    expect(by.evt_drop).toMatchObject({
      result: "abandoned",
      next_attempt_at: null,
    });
    expect(by.evt_done.result).toBe("delivered");
  });

  test("the same url again is not a change", async () => {
    const npo = await tenant();
    const { endpoint } = await made(npo);
    await set_state(endpoint.id, "enabled");
    const r = await update_endpoint(db(), npo, endpoint.id, { url: URL_A });
    expect(r).toMatchObject({ ok: true, endpoint: { state: "enabled" } });
  });

  test("a bad url is refused and the endpoint stays as it was; another nonprofit's id is not found", async () => {
    const mine = await tenant();
    const theirs = await tenant();
    const { endpoint } = await made(mine);
    const other = await made(theirs);

    expect(
      await update_endpoint(db(), mine, endpoint.id, { url: "http://x.org/in" })
    ).toMatchObject({ ok: false, code: "invalid_url" });
    expect((await get_endpoint(db(), mine, endpoint.id))?.url).toBe(URL_A);
    expect(
      await update_endpoint(db(), mine, other.endpoint.id, { types: [] })
    ).toEqual({ ok: false, code: "not_found" });
    expect(
      (await get_endpoint(db(), theirs, other.endpoint.id))?.types
    ).toHaveLength(EVENT_TYPES.length);
  });
});

describe("pause and resume", () => {
  test("pause acts at once, and repeating it changes nothing", async () => {
    const npo = await tenant();
    const { endpoint } = await made(npo);
    await set_state(endpoint.id, "enabled");

    expect(await pause_endpoint(db(), npo, endpoint.id)).toMatchObject({
      ok: true,
      endpoint: { state: "paused" },
    });
    expect(await pause_endpoint(db(), npo, endpoint.id)).toMatchObject({
      ok: true,
      endpoint: { state: "paused" },
    });
  });

  test("an endpoint that has not passed its test can be neither paused nor resumed into service", async () => {
    const npo = await tenant();
    const { endpoint } = await made(npo);
    expect(await pause_endpoint(db(), npo, endpoint.id)).toMatchObject({
      ok: false,
      code: "invalid_state",
    });
    expect(await resume_endpoint(db(), npo, endpoint.id)).toMatchObject({
      ok: false,
      code: "invalid_state",
    });
    await set_state(endpoint.id, "disabled");
    expect(await resume_endpoint(db(), npo, endpoint.id)).toMatchObject({
      ok: false,
      code: "invalid_state",
    });
    expect((await get_endpoint(db(), npo, endpoint.id))?.state).toBe(
      "disabled"
    );
  });

  test("a disabled endpoint cannot be paused and resumed past its test", async () => {
    const npo = await tenant();
    const { endpoint } = await made(npo);
    await set_state(endpoint.id, "disabled");
    expect(await pause_endpoint(db(), npo, endpoint.id)).toMatchObject({
      ok: false,
      code: "invalid_state",
    });
    expect((await get_endpoint(db(), npo, endpoint.id))?.state).toBe(
      "disabled"
    );
  });

  test("a url changed while paused returns it to its test, so resume refuses", async () => {
    const npo = await tenant();
    const { endpoint } = await made(npo);
    await set_state(endpoint.id, "paused");
    await update_endpoint(db(), npo, endpoint.id, {
      url: "https://moved.example.org/in",
    });
    expect(await resume_endpoint(db(), npo, endpoint.id)).toMatchObject({
      ok: false,
      code: "invalid_state",
    });
    expect((await get_endpoint(db(), npo, endpoint.id))?.state).toBe(
      "awaiting_test"
    );
  });

  test("pause and resume with another nonprofit's id are not found and change nothing", async () => {
    const mine = await tenant();
    const theirs = await tenant();
    const other = await made(theirs);
    await set_state(other.endpoint.id, "enabled");
    expect(await pause_endpoint(db(), mine, other.endpoint.id)).toEqual({
      ok: false,
      code: "not_found",
    });
    await set_state(other.endpoint.id, "paused");
    expect(await resume_endpoint(db(), mine, other.endpoint.id)).toEqual({
      ok: false,
      code: "not_found",
    });
    expect((await get_endpoint(db(), theirs, other.endpoint.id))?.state).toBe(
      "paused"
    );
  });

  test("a pause and resume renews the window of a delivery whose attempt is in flight, keeps its claim, and expiry then leaves it alone", async () => {
    const npo = await tenant();
    const { endpoint } = await made(npo);
    await set_state(endpoint.id, "enabled");
    const claimed_event = await insert_event(t, npo);
    // five minutes from the 72-hour give-up, claimed by an attempt in flight
    await t.db.insert(deliveries).values({
      endpoint_id: endpoint.id,
      event_id: claimed_event,
      event_type: "payment.settled",
      result: "retrying",
      attempts: 6,
      created_at: sql`now() - interval '71 hours 55 minutes'`,
      next_attempt_at: sql`now() - interval '1 second'`,
      claimed_until: sql`now() + interval '2 minutes'`,
    });
    const [before] = await t.db.select().from(deliveries);

    await pause_endpoint(db(), npo, endpoint.id);
    await resume_endpoint(db(), npo, endpoint.id);

    const [after] = await t.db.select().from(deliveries);
    // the claim and the attempt's own schedule are as they were
    expect(after.claimed_until).toBe(before.claimed_until);
    expect(after.next_attempt_at).toBe(before.next_attempt_at);
    expect(after.result).toBe("retrying");
    // the window is renewed
    expect(Date.now() - Date.parse(after.created_at)).toBeLessThan(60_000);

    // the worker dies: the claim lapses, and the old deadline passes
    await t.db
      .update(deliveries)
      .set({ claimed_until: sql`now() - interval '1 second'` });
    await expire(db());
    expect((await t.db.select().from(deliveries))[0]).toMatchObject({
      result: "retrying",
    });
  });

  test("resume enables and queues what was missed inside the 90 days, never what was delivered", async () => {
    const npo = await tenant();
    const { endpoint } = await made(npo);
    await set_state(endpoint.id, "paused");
    const delivered = await insert_event(t, npo);
    const abandoned = await insert_event(t, npo);
    const missed = await insert_event(t, npo);
    const other_type = await insert_event(t, npo, { type: "payout.settled" });
    const aged = await insert_event(t, npo, { age_days: 91 });
    await update_endpoint(db(), npo, endpoint.id, {
      types: ["payment.settled"],
    });
    await t.db.insert(deliveries).values([
      {
        endpoint_id: endpoint.id,
        event_id: delivered,
        event_type: "payment.settled",
        result: "delivered",
        attempts: 1,
        last_status: 204,
      },
      {
        endpoint_id: endpoint.id,
        event_id: abandoned,
        event_type: "payment.settled",
        result: "abandoned",
        attempts: 9,
        last_status: 500,
        created_at: new Date(Date.now() - 80 * 3600 * 1000).toISOString(),
        occurred_at: new Date(Date.now() - 80 * 3600 * 1000).toISOString(),
      },
    ]);

    const r = await resume_endpoint(db(), npo, endpoint.id);

    expect(r).toMatchObject({ ok: true, endpoint: { state: "enabled" } });
    const rows = await t.db.select().from(deliveries);
    const by = Object.fromEntries(rows.map((d) => [d.event_id, d]));
    expect(by[delivered]).toMatchObject({ result: "delivered", attempts: 1 });
    expect(by[abandoned]).toMatchObject({ result: "retrying", attempts: 9 });
    // a row already in the log keeps its place there
    expect(Date.parse(by[abandoned].occurred_at)).toBeLessThan(
      Date.now() - 60_000 * 60
    );
    expect(by[missed]).toMatchObject({ result: "retrying", attempts: 0 });
    // the log keeps the event's own order, not the moment of the resume
    const [ev] = await t.db
      .select({ at: partner_events.created_at })
      .from(partner_events)
      .where(eq(partner_events.id, missed));
    expect(Date.parse(by[missed].occurred_at)).toBe(Date.parse(ev.at));
    // a window of its own: the abandoned one's 72 hours start over
    const [{ fresh }] = (
      await t.db.execute(
        sql`select created_at > now() - interval '1 minute' as fresh from partner_webhook_deliveries where event_id = ${abandoned}`
      )
    ).rows as { fresh: boolean }[];
    expect(fresh).toBe(true);
    expect(by[other_type]).toBeUndefined();
    expect(by[aged]).toBeUndefined();
  });

  test("resume never queues an event from before the endpoint existed", async () => {
    const npo = await tenant();
    const early = await insert_event(t, npo, { age_days: 5 });
    const { endpoint } = await made(npo, URL_A, false);
    await set_state(endpoint.id, "paused");
    await resume_endpoint(db(), npo, endpoint.id);
    const rows = await t.db.select().from(deliveries);
    expect(rows.map((d) => d.event_id)).not.toContain(early);
  });
});

describe("rotate_endpoint", () => {
  test("returns the new secret once, and signs with both while the overlap holds", async () => {
    const npo = await tenant();
    const first = await made(npo);

    const r = await rotate_endpoint(db(), npo, first.endpoint.id);
    if (!r.ok) throw new Error("rotate failed");

    expect(r.secret).not.toBe(first.secret);
    expect(r.endpoint).toMatchObject({
      last4: shown_last4(r.secret),
      previous_last4: shown_last4(first.secret),
    });
    expect(r.endpoint.previous_secret_until).toEqual(expect.any(String));
    const hours =
      (Date.parse(r.endpoint.previous_secret_until!) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);
    const row = (await load(db(), npo, first.endpoint.id))!;
    expect(secrets_of(row)).toEqual([r.secret, first.secret]);
    // a read never shows either secret
    expect(
      JSON.stringify(await get_endpoint(db(), npo, first.endpoint.id))
    ).not.toContain(r.secret);
  });

  test("after the overlap the old secret is gone from the signing list and from the row", async () => {
    const npo = await tenant();
    const first = await made(npo);
    const r = await rotate_endpoint(db(), npo, first.endpoint.id);
    if (!r.ok) throw new Error("rotate failed");
    await t.db
      .update(endpoints)
      .set({ previous_secret_until: sql`now() - interval '1 second'` })
      .where(eq(endpoints.id, first.endpoint.id));

    // lapsed: not signed with, not shown, even before the sweep clears it
    const lapsed = (await load(db(), npo, first.endpoint.id))!;
    expect(secrets_of(lapsed)).toEqual([r.secret]);
    expect(await get_endpoint(db(), npo, first.endpoint.id)).not.toHaveProperty(
      "previous_last4"
    );

    await expire(db());
    const [row] = await t.db.select().from(endpoints);
    expect(row.previous_secret_sealed).toBeNull();
    expect(row.previous_secret_until).toBeNull();
  });

  test("a second rotation inside the overlap is refused, and both secrets stay as they were", async () => {
    const npo = await tenant();
    const first = await made(npo);
    const one = await rotate_endpoint(db(), npo, first.endpoint.id);
    if (!one.ok) throw new Error("rotate failed");
    const before = (await load(db(), npo, first.endpoint.id))!;

    const two = await rotate_endpoint(db(), npo, first.endpoint.id);

    expect(two).toEqual({
      ok: false,
      code: "rotation_in_flight",
      until: before.previous_secret_until,
    });
    const after = (await load(db(), npo, first.endpoint.id))!;
    expect(after.secret_sealed).toBe(before.secret_sealed);
    expect(after.previous_secret_sealed).toBe(before.previous_secret_sealed);
    expect(after.previous_secret_until).toBe(before.previous_secret_until);
    expect(secrets_of(after)).toEqual([one.secret, first.secret]);
  });

  test("a rotation after the overlap has lapsed goes through, and only two secrets sign", async () => {
    const npo = await tenant();
    const first = await made(npo);
    const one = await rotate_endpoint(db(), npo, first.endpoint.id);
    if (!one.ok) throw new Error("rotate failed");
    await t.db
      .update(endpoints)
      .set({ previous_secret_until: sql`now() - interval '1 second'` })
      .where(eq(endpoints.id, first.endpoint.id));

    const two = await rotate_endpoint(db(), npo, first.endpoint.id);
    if (!two.ok) throw new Error("rotate failed");

    const row = (await load(db(), npo, first.endpoint.id))!;
    expect(secrets_of(row)).toEqual([two.secret, one.secret]);
    expect(secrets_of(row)).not.toContain(first.secret);
  });

  test("another nonprofit's endpoint, or one already removed, is not found", async () => {
    const mine = await tenant();
    const theirs = await tenant();
    const other = await made(theirs);
    expect(await rotate_endpoint(db(), mine, other.endpoint.id)).toEqual({
      ok: false,
      code: "not_found",
    });
    expect(
      (await load(db(), theirs, other.endpoint.id))?.previous_secret_sealed
    ).toBeNull();
  });
});

describe("remove_endpoint", () => {
  test("deletes the endpoint and its deliveries; a second call is false, not an error", async () => {
    const npo = await tenant();
    const { endpoint } = await made(npo);
    const ev = await insert_event(t, npo);
    await t.db.insert(deliveries).values({
      endpoint_id: endpoint.id,
      event_id: ev,
      event_type: "payment.settled",
      result: "retrying",
    });

    expect(await remove_endpoint(db(), npo, endpoint.id)).toBe(true);
    expect(await t.db.select().from(deliveries)).toEqual([]);
    expect(await remove_endpoint(db(), npo, endpoint.id)).toBe(false);
    expect(await remove_endpoint(db(), npo, "not-a-uuid")).toBe(false);
  });

  test("another nonprofit's endpoint is left alone", async () => {
    const mine = await tenant();
    const theirs = await tenant();
    const other = await made(theirs);
    expect(await remove_endpoint(db(), mine, other.endpoint.id)).toBe(false);
    expect(await list_endpoints(db(), theirs)).toHaveLength(1);
  });
});
