import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import type { TestDb } from "$/pg/test-utils/pglite";

// --- hoisted refs ---

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const signer_eid = vi.hoisted(() => ({ current: "r-1" }));
const stale_read = vi.hoisted(() => ({ current: null as any }));

// --- mocks ---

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

vi.mock("$/kit/queue", () => ({ enqueue: vi.fn() }));

// `reg_get` only, so `stale_read` can hand back a row the reset has already
// overtaken while the real conditional write runs against the live one.
vi.mock("$/pg/queries/registration", async (orig) => {
  const actual = await orig<typeof import("$/pg/queries/registration")>();
  return {
    ...actual,
    reg_get: async (id: string) => stale_read.current ?? actual.reg_get(id),
  };
});

// the real one resolves the registration id through anvil's graphql api
vi.mock("./helpers", () => ({
  signer_fn: async () => ({
    eid: signer_eid.current,
    name: "Jane Doe",
    email: "jane@test.com",
  }),
}));

// --- imports (after mocks) ---

import { eq } from "drizzle-orm";
import { enqueue } from "$/kit/queue";
import { registrations } from "$/pg/schema/registration";
import { create_test_db } from "$/pg/test-utils/pglite";
import { etch_complete } from "./etch-complete";
import type { EtchPacket } from "./types";

const BASE = "https://app.test";
const EID = "docGroupCurrent";

const payload = (doc_eid = EID) =>
  ({
    signers: [{ eid: "signerEid" }],
    documentGroup: { eid: doc_eid },
  }) as unknown as EtchPacket.Data;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  await test_db.current!.db.delete(registrations);
  signer_eid.current = "r-1";
  stale_read.current = null;
  vi.mocked(enqueue).mockClear();
});

/** in review with its agreement sent, unless `cols` says otherwise */
async function seed(cols: Partial<typeof registrations.$inferInsert>) {
  await test_db.current!.db.insert(registrations).values({
    id: "r-1",
    r_id: "jane@test.com",
    status: "02",
    o_type: "us-model-c",
    fsa_released_at: "2026-12-24T09:00:00.000Z",
    ...cols,
  });
}

const row = async () =>
  (
    await test_db
      .current!.db.select()
      .from(registrations)
      .where(eq(registrations.id, "r-1"))
  )[0]!;

describe("etch_complete", () => {
  test("records the packet the row is waiting on", async () => {
    await seed({
      o_fsa_doc_eid: EID,
      o_fsa_signing_url: "https://anvil.test/sign",
    });

    expect(await etch_complete(payload(), BASE)).toBe(
      `${BASE}/api/anvil-doc/${EID}`
    );
    expect((await row()).o_fsa_signed_doc_url).toBe(
      `${BASE}/api/anvil-doc/${EID}`
    );
    expect(vi.mocked(enqueue).mock.calls[0]![0]).toMatchObject({
      id: "reg-updated",
      payload: {
        id: "r-1",
        // approved on the way out of the queue, not here
        status: "02",
        o_fsa_signed_doc_url: `${BASE}/api/anvil-doc/${EID}`,
      },
    });
  });

  // the row moved on to a second packet while the first was still out
  test("ignores a packet the row has since replaced", async () => {
    await seed({
      o_fsa_doc_eid: "docGroupCurrent2",
      o_fsa_signing_url: "https://anvil.test/sign-2",
    });

    expect(await etch_complete(payload("docGroupStale"), BASE)).toBeUndefined();
    expect((await row()).o_fsa_signed_doc_url).toBeNull();
  });

  // the case the reset paths exist for: writing the url back would republish
  // the superseded agreement, since `is_fsa_doc_eid` matches a signed url by
  // its last path segment.
  test("ignores a packet whose agreement was invalidated", async () => {
    await seed({});

    expect(await etch_complete(payload(), BASE)).toBeUndefined();
    expect((await row()).o_fsa_signed_doc_url).toBeNull();
  });

  test("records a draft signed before the agreement moved behind review", async () => {
    // the row can predate the eid column too: with nothing to compare against,
    // the signing url stands in, which the reset paths clear as well.
    await seed({
      status: "01",
      o_type: "other",
      fsa_released_at: null,
      o_fsa_signing_url: "https://anvil.test/sign",
    });

    expect(await etch_complete(payload(), BASE)).toBe(
      `${BASE}/api/anvil-doc/${EID}`
    );
    expect(await row()).toMatchObject({
      status: "01",
      o_fsa_signed_doc_url: `${BASE}/api/anvil-doc/${EID}`,
    });
  });

  // the reset commits between this handler's read and its write: a check made
  // on the read passes, and the write it lets through undoes the reset.
  test("loses to a reset that lands after its own read", async () => {
    await seed({});
    stale_read.current = {
      id: "r-1",
      o_fsa_doc_eid: EID,
      o_fsa_signing_url: "https://anvil.test/sign",
    };

    expect(await etch_complete(payload(), BASE)).toBeUndefined();
    expect((await row()).o_fsa_signed_doc_url).toBeNull();
  });

  test("ignores a replay, so the signature is announced once", async () => {
    await seed({ o_fsa_doc_eid: EID });
    await etch_complete(payload(), BASE);
    const signed = await row();

    expect(await etch_complete(payload(), BASE)).toBeUndefined();
    expect(await row()).toEqual(signed);
    expect(enqueue).toHaveBeenCalledOnce();
  });

  test("ignores a signature on an application rejected meanwhile", async () => {
    await seed({ status: "04", fsa_released_at: null, o_fsa_doc_eid: EID });

    expect(await etch_complete(payload(), BASE)).toBeUndefined();
    expect((await row()).o_fsa_signed_doc_url).toBeNull();
    expect(enqueue).not.toHaveBeenCalled();
  });

  test("faults on a signer no registration claims", async () => {
    signer_eid.current = "r-unknown";
    await seed({ o_fsa_doc_eid: EID });

    await expect(etch_complete(payload(), BASE)).rejects.toThrow(/not found/);
  });
});
