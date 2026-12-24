import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import type { TStatus } from "@/reg/schema";
import type { TestDb } from "../test-utils/pglite";

// --- hoisted refs ---

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));

// --- mocks ---

// the query reads the module-level handle rather than taking one, so the
// pglite db is swapped in behind it.
vi.mock("../db", () => ({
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

// --- imports (after mocks) ---

import { eq } from "drizzle-orm";
import { registrations } from "../schema/registration";
import { create_test_db } from "../test-utils/pglite";
import {
  reg_claim_fsa_alert,
  reg_fsa_packet,
  reg_fsa_signed,
} from "./registration";

const SEEN_AT = "2026-08-24T10:00:00.000Z";
const PACKET = {
  o_fsa_signing_url: "https://anvil.test/sign",
  o_fsa_doc_eid: "docGroupNew",
};

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  await test_db.current!.db.delete(registrations);
  await test_db.current!.db.insert(registrations).values({
    id: "r-1",
    r_id: "jane@test.com",
    status: "01",
    updated_at: SEEN_AT,
  });
});

const row = async () =>
  (
    await test_db
      .current!.db.select()
      .from(registrations)
      .where(eq(registrations.id, "r-1"))
  )[0]!;

const set_status = (status: TStatus | null) =>
  test_db
    .current!.db.update(registrations)
    .set({ status })
    .where(eq(registrations.id, "r-1"));

describe("reg_fsa_packet", () => {
  test("writes onto the row the packet was generated from", async () => {
    const res = await reg_fsa_packet("r-1", SEEN_AT, PACKET);

    expect(res.won).toBe(true);
    expect((await row()).o_fsa_doc_eid).toBe("docGroupNew");
  });

  // anvil mints the packet over the network, so a reset has a window to commit
  // between the read that fed it and this write.
  test("refuses a row that moved on while the packet was minted", async () => {
    await test_db
      .current!.db.update(registrations)
      .set({ updated_at: "2026-08-24T10:00:01.000Z" })
      .where(eq(registrations.id, "r-1"));

    expect((await reg_fsa_packet("r-1", SEEN_AT, PACKET)).won).toBe(false);
    expect((await row()).o_fsa_doc_eid).toBeNull();
  });

  // a packet for an application in review or approved is one nobody should be
  // signing.
  test.each<TStatus>(["02", "03"])(
    "leaves a %s row untouched and reports the miss",
    async (status) => {
      await set_status(status);

      const res = await reg_fsa_packet("r-1", SEEN_AT, PACKET);

      expect(res).toMatchObject({ won: false, row: { status } });
      const after = await row();
      expect(after.status).toBe(status);
      expect(after.o_fsa_doc_eid).toBeNull();
      expect(after.updated_at).toBe(SEEN_AT);
    }
  );

  // a rejected application being re-signed goes back to draft with its packet.
  test.each<TStatus>(["01", "04"])(
    "writes the packet and draft status onto a %s row",
    async (status) => {
      await set_status(status);

      const res = await reg_fsa_packet("r-1", SEEN_AT, PACKET);

      expect(res).toMatchObject({
        won: true,
        row: { status: "01", o_fsa_doc_eid: "docGroupNew" },
      });
      expect((await row()).status).toBe("01");
    }
  );

  test("stamps its own updated_at, so the next packet needs the new one", async () => {
    await reg_fsa_packet("r-1", SEEN_AT, PACKET);

    expect((await row()).updated_at).not.toBe(SEEN_AT);
    const again = await reg_fsa_packet("r-1", SEEN_AT, {
      o_fsa_doc_eid: "docGroupTwo",
    });
    expect(again.won).toBe(false);
  });
});

test("only one delivery claims the review alert, and the claim leaves updated_at alone", async () => {
  await test_db.current!.db.update(registrations).set({
    o_type: "us-model-c",
    fsa_review_requested_at: SEEN_AT,
  });
  const claims = await Promise.all([
    reg_claim_fsa_alert("r-1"),
    reg_claim_fsa_alert("r-1"),
  ]);
  expect(claims.sort()).toEqual([false, true]);
  expect(await row()).toMatchObject({
    fsa_alerted_at: expect.any(String),
    updated_at: SEEN_AT,
  });
});

test.each(["us-npo-no-irs-letter", "us-model-c"] as const)(
  "%s blocks a new packet, and the completion of a stored one, until staff release",
  async (o_type) => {
    const { db } = test_db.current!;
    await db.update(registrations).set({
      o_type,
      o_fsa_doc_eid: "stale",
    });
    expect(await reg_claim_fsa_alert("r-1")).toBe(false);
    await db.update(registrations).set({ fsa_review_requested_at: SEEN_AT });
    expect((await reg_fsa_packet("r-1", SEEN_AT, PACKET)).won).toBe(false);
    expect((await reg_fsa_signed("r-1", "stale", "signed")).won).toBe(false);
    expect(await row()).toMatchObject({
      o_fsa_doc_eid: "stale",
      o_fsa_signed_doc_url: null,
      updated_at: SEEN_AT,
    });
    await db.update(registrations).set({ fsa_released_at: SEEN_AT });
    expect(await reg_claim_fsa_alert("r-1")).toBe(false);
    expect((await reg_fsa_packet("r-1", SEEN_AT, PACKET)).won).toBe(true);
    expect(
      (await reg_fsa_signed("r-1", PACKET.o_fsa_doc_eid, "signed")).won
    ).toBe(true);
    expect((await row()).o_fsa_signed_doc_url).toBe("signed");
  }
);
