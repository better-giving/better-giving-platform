import { eq } from "drizzle-orm";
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
import { doc_args } from "$/__tests__/fixtures/route-args";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const deductions = vi.hoisted(() => ({ on: false }));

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
vi.mock("$/kit/stripe", () => ({ stripe: {} }));
vi.mock("$/env", async (importOriginal) => {
  const real = await importOriginal<typeof import("$/env")>();
  return {
    ...real,
    stripe: { ...real.stripe, connect_routing: true },
    get owed_deductions() {
      return deductions.on;
    },
  };
});
// terms posted before every gift here, so a row a run may net once its notice
// is sent
vi.mock("@/terms", async (io) => ({
  ...(await io<typeof import("@/terms")>()),
  TERMS_RECOVERY_FROM: "2026-01-01",
  TERMS_POSTED: "",
}));
vi.mock("@/errors/report", () => ({ report_degraded: vi.fn() }));
vi.mock("#/.server/auth", async () =>
  (await import("$/auth/test-utils")).make_auth_mock()
);

import { seed_npo } from "$/__tests__/fixtures/funds";
import { seed_held, seed_owed } from "$/__tests__/fixtures/owed";
import { admin_ctx, user_ctx } from "$/auth/test-utils";
import { dists } from "$/pg/schema/dist";
import { donations } from "$/pg/schema/donation";
import { npos } from "$/pg/schema/npo";
import { owed_amounts, owed_notices } from "$/pg/schema/owed";
import { npo_wire_details, payouts } from "$/pg/schema/payout";
import { create_test_db } from "$/pg/test-utils/pglite";
import { loader } from "./api";

const db = () => test_db.current!.db;
let npo_id: number;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  deductions.on = false;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-06T09:00:00.000Z"));
  await db().delete(owed_notices);
  await db().delete(owed_amounts);
  await db().delete(payouts);
  await db().delete(dists);
  await db().delete(donations);
  await db().delete(npo_wire_details);
  await db().delete(npos);
  // stripe disconnected by the npo, no bank: stripe stands in for one, so
  // the loader reads what is held
  const row = await seed_npo(db(), {
    registration_number: "EIN-BANK-LOADER",
    stripe_account_id: "acct_gone",
    stripe_deauthorized_at: "2026-09-01T00:00:00.000Z",
  });
  npo_id = row!.id;
});

afterEach(() => {
  vi.useRealTimers();
});

async function load(role = "user") {
  return loader({
    ...doc_args(new Request(`https://app.test/admin/${npo_id}/banking`)),
    context: {
      get: (k: unknown) =>
        k === admin_ctx ? npo_id : k === user_ctx ? { role } : undefined,
    },
  } as any);
}

describe("banking loader — payouts by hand", () => {
  test.each([
    ["manual_wire", true],
    ["wise", false],
  ] as const)("%s: by_hand is %s", async (payout_method, by_hand) => {
    await db().update(npos).set({ payout_method }).where(eq(npos.id, npo_id));

    expect((await load()).by_hand).toBe(by_hand);
  });
});

describe("banking loader — wire details", () => {
  const details = {
    account_holder: "Island Rescue",
    account_number: "0012 3456-78 90",
    currency: "USD",
    bank_name: "Island Bank",
    holder_address: "12 Ocean Lane",
    bank_address: null,
    swift_bic: "ISLBSXSX",
    routing_number: "000001234",
    intermediary_bank: null,
  };
  const note = "Statement received by email";

  beforeEach(async () => {
    await db()
      .update(npos)
      .set({ payout_method: "manual_wire" })
      .where(eq(npos.id, npo_id));
  });

  test("only staff get the full account and internal note, even on the same Banking URL", async () => {
    await db()
      .insert(npo_wire_details)
      .values({ npo_id, ...details, note });
    expect((await load("admin")).wire).toEqual({
      ...details,
      staff: true,
      note,
    });
    const member = await load();
    expect(member.wire).toEqual({
      ...details,
      staff: false,
      account_number: "Ending in 7890",
    });
    expect(JSON.stringify(member)).not.toContain(details.account_number);
    expect(JSON.stringify(member)).not.toContain(note);
  });

  test("never reveals an entire short identifier to a member", async () => {
    await db()
      .insert(npo_wire_details)
      .values({ npo_id, ...details, account_number: "01-2 3" });
    expect((await load()).wire?.account_number).toBe("On file");
  });

  test("no wire details when only another nonprofit has them", async () => {
    const other = await seed_npo(db(), { payout_method: "manual_wire" });
    await db()
      .insert(npo_wire_details)
      .values({ ...details, npo_id: other.id });
    expect((await load("admin")).wire).toBeNull();
  });

  test("switching back to Wise hides saved wire details from the Banking page", async () => {
    await db()
      .insert(npo_wire_details)
      .values({ npo_id, ...details, note });
    await db()
      .update(npos)
      .set({ payout_method: "wise" })
      .where(eq(npos.id, npo_id));
    expect((await load("admin")).wire).toBeNull();
  });
});

describe("banking loader — held money", () => {
  test("the held card is net of what the npo owes", async () => {
    deductions.on = true;
    await seed_held(db(), npo_id, 100);
    await seed_owed(db(), npo_id, 30.5);

    const data = await load();

    expect(data.held?.total).toBe(100);
    expect(data.held?.net).toBe(69.5);
  });

  test("nothing is held for a bank when staff wire the payouts by hand", async () => {
    await db()
      .update(npos)
      .set({ payout_method: "manual_wire" })
      .where(eq(npos.id, npo_id));
    await seed_held(db(), npo_id, 100);

    expect((await load()).held).toBeNull();
  });
});
