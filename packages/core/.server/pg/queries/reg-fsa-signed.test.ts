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
import { reg_fsa_signed } from "./registration";

const SEEN_AT = "2026-08-24T10:00:00.000Z";
const EID = "docGroup1";
const URL = `https://app.test/api/anvil-doc/${EID}`;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  await test_db.current!.db.delete(registrations);
});

type Row = typeof registrations.$inferInsert;

/** a sent agreement waiting for its signature */
const seed = (columns: Partial<Row> = {}) =>
  test_db.current!.db.insert(registrations).values({
    id: "r-1",
    r_id: "jane@test.com",
    status: "02",
    o_type: "other",
    fsa_released_at: SEEN_AT,
    o_fsa_signing_url: "https://anvil.test/sign",
    o_fsa_doc_eid: EID,
    updated_at: SEEN_AT,
    ...columns,
  });

const row = async () =>
  (
    await test_db
      .current!.db.select()
      .from(registrations)
      .where(eq(registrations.id, "r-1"))
  )[0]!;

describe("reg_fsa_signed", () => {
  test.each<TOrgType>(["other", "us-npo-no-irs-letter", "us-model-c"])(
    "records the signed %s agreement of an application in review",
    async (o_type) => {
      await seed({ o_type });

      expect(await reg_fsa_signed("r-1", EID, URL)).toMatchObject({
        won: true,
        row: { status: "02", o_fsa_signed_doc_url: URL },
      });
    }
  );

  // an international applicant could sign as a draft before the agreement
  // moved behind review, and that signature was paid for
  test.each<TStatus>(["01", "04"])(
    "records an international packet handed out on a %s row, status unchanged",
    async (status) => {
      await seed({ status, fsa_released_at: null });

      expect(await reg_fsa_signed("r-1", EID, URL)).toMatchObject({
        won: true,
        row: { status, o_fsa_signed_doc_url: URL },
      });
    }
  );

  test.each<[string, Partial<Row>]>([
    ["an approved application", { status: "03" }],
    ["an agreement staff haven't sent", { fsa_released_at: null }],
    ["an agreement already signed", { o_fsa_signed_doc_url: "signed" }],
    ["another packet", { o_fsa_doc_eid: "docGroup2" }],
    ["a U.S. draft", { status: "01", o_type: "us-model-c" }],
  ])("leaves %s untouched and reports the miss", async (_, columns) => {
    await seed(columns);
    const before = await row();

    expect((await reg_fsa_signed("r-1", EID, URL)).won).toBe(false);
    expect(await row()).toEqual(before);
  });
});
