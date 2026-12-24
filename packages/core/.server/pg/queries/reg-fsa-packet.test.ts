import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import type { TOrgType, TStatus } from "@/reg/schema";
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
import { reg_fsa_packet } from "./registration";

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
    status: "02",
    o_type: "other",
    fsa_released_at: SEEN_AT,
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

const set = (columns: Partial<typeof registrations.$inferInsert>) =>
  test_db
    .current!.db.update(registrations)
    .set(columns)
    .where(eq(registrations.id, "r-1"));

describe("reg_fsa_packet", () => {
  test.each<TOrgType>(["other", "us-npo-no-irs-letter", "us-model-c"])(
    "records the packet of a sent %s agreement, still in review",
    async (o_type) => {
      await set({ o_type });
      expect(await reg_fsa_packet("r-1", SEEN_AT, PACKET)).toMatchObject({
        won: true,
        row: { status: "02", o_fsa_doc_eid: "docGroupNew" },
      });
    }
  );

  // anvil mints the packet over the network, so a reset has a window to commit
  // between the read that fed it and this write.
  test("refuses a row that moved on while the packet was minted", async () => {
    await set({ updated_at: "2026-08-24T10:00:01.000Z" });

    expect((await reg_fsa_packet("r-1", SEEN_AT, PACKET)).won).toBe(false);
    expect((await row()).o_fsa_doc_eid).toBeNull();
  });

  // each signature is paid for, so nobody signs before staff review or twice
  test.each<[string, Partial<typeof registrations.$inferInsert>]>([
    ["a draft", { status: "01" satisfies TStatus }],
    ["an approved application", { status: "03" satisfies TStatus }],
    ["a rejected application", { status: "04" satisfies TStatus }],
    ["an agreement staff haven't sent", { fsa_released_at: null }],
    ["a signed agreement", { o_fsa_signed_doc_url: "signed" }],
    ["a 501(c)(3)", { o_type: "501c3" }],
  ])("refuses a packet for %s", async (_, columns) => {
    await set(columns);
    const before = await row();

    expect((await reg_fsa_packet("r-1", SEEN_AT, PACKET)).won).toBe(false);
    expect(await row()).toEqual(before);
  });

  test("stamps its own updated_at, so the next packet needs the new one", async () => {
    await reg_fsa_packet("r-1", SEEN_AT, PACKET);

    expect((await row()).updated_at).not.toBe(SEEN_AT);
    const again = await reg_fsa_packet("r-1", SEEN_AT, {
      o_fsa_doc_eid: "docGroupTwo",
    });
    expect(again.won).toBe(false);
  });
});
