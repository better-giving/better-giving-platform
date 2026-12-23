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
import { seed_npo } from "#/__tests__/fixtures/funds";
import {
  seed_hosted_member,
  site_write,
} from "#/__tests__/fixtures/partner-dashboard";
import type { TestDb } from "../../pg/test-utils/pglite";

const t = vi.hoisted(() => ({ current: null as TestDb | null }));
vi.mock("../../pg/db", () => ({
  db: new Proxy({}, { get: (_, p) => Reflect.get(t.current!.db, p) }),
}));
vi.mock("#/errors/report", () => ({
  report_error: vi.fn(),
  report_degraded: vi.fn(),
  report_degraded_null: vi.fn(() => null),
}));
vi.mock("../../kit/queue", () => ({ schedule: vi.fn(async () => {}) }));
vi.mock("#/.server/auth", async () =>
  (await import("../../auth/test-utils")).make_auth_mock()
);
vi.mock("#/.server/toast", async () => {
  const { redirect } = await import("react-router");
  return { redirectWithSuccess: vi.fn((url: string) => redirect(url)) };
});

const { create_test_db } = await import("../../pg/test-utils/pglite");
const { bal_txs } = await import("../../pg/schema/bal-tx");
const { hosted_sites } = await import("../../pg/schema/hosted-sites");
const { nav_holders, nav_log_positions, nav_logs } =
  await import("../../pg/schema/nav");
const { npos } = await import("../../pg/schema/npo");
const { partner_dashboard_idempotency, partner_members } =
  await import("../../pg/schema/partner");
const { payouts } = await import("../../pg/schema/payout");
const { rate_limit_windows } = await import("../../pg/schema/rate-limit");
const { request_hash_of, with_dashboard_idempotency } =
  await import("../../partner/dashboard/writes");
const payout_minimum = await import("./dashboard.payout-minimum");
const transfers = await import("./dashboard.transfers");
const withdrawals = await import("./dashboard.withdrawals");

const db = () => t.current!.db;
const NOW = "2026-11-25T10:00:00.000Z";

beforeAll(async () => {
  t.current = await create_test_db();
}, 30_000);
afterAll(async () => {
  await t.current?.client.close();
});
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
  for (const tb of [
    rate_limit_windows,
    partner_members,
    hosted_sites,
    partner_dashboard_idempotency,
    bal_txs,
    nav_holders,
    nav_log_positions,
    nav_logs,
    payouts,
    npos,
  ])
    await db().delete(tb);
});
afterEach(() => {
  vi.useRealTimers();
});

/** a hosted nonprofit in a fund priced at $10 a unit, whose site's member
 * has money access unless `members` says otherwise */
const hosted = async (
  over: Parameters<typeof seed_npo>[1] = {},
  members?: { email: string; money: boolean }[] | null
) => {
  const npo = (await seed_npo(db(), { name: "Bright Path Trust", ...over }))!;
  await seed_hosted_member(
    db(),
    npo.id,
    members === undefined ? {} : { members }
  );
  return npo.id;
};

/** the fund's units priced at $10 */
const seed_fund_price = async () => {
  const date = "2026-01-01T00:00:00.000Z";
  // nav_logs' deferred trigger wants its positions in the same transaction
  await db().transaction(async (pg) => {
    await pg.insert(nav_logs).values({
      date,
      reason: "seed",
      units: 100,
      price: 10,
      price_updated: date,
    });
    await pg.insert(nav_log_positions).values({
      date,
      ticker: "CASH",
      qty: 1000,
      price: 1,
      value: 1000,
      price_date: date,
    });
  });
};

const json = async (r: unknown) => {
  const res = r as Response;
  return {
    status: res.status,
    cc: res.headers.get("cache-control"),
    retry_after: res.headers.get("retry-after"),
    body: await res.json(),
  };
};

const ledger = async (npo_id: number) => {
  const [npo] = await db()
    .select({
      liq: npos.liq,
      cash: npos.cash,
      lock_units: npos.lock_units,
      payout_minimum: npos.payout_minimum,
    })
    .from(npos)
    .where(eq(npos.id, npo_id));
  const txs = await db()
    .select()
    .from(bal_txs)
    .where(eq(bal_txs.npo_id, npo_id));
  const pays = await db()
    .select()
    .from(payouts)
    .where(eq(payouts.npo_id, npo_id));
  return { ...npo, txs, payouts: pays };
};

const put_min = (id: number, body: unknown, o: object = {}) =>
  payout_minimum.action(
    site_write(id, "/dashboard/payout-minimum", { method: "PUT", body, ...o })
  );
const transfer = (id: number, body: unknown, o: object = {}) =>
  transfers.action(
    site_write(id, "/dashboard/transfers", {
      method: "POST",
      body,
      idem: "k-1",
      ...o,
    })
  );
const withdraw = (id: number, body: unknown, o: object = {}) =>
  withdrawals.action(
    site_write(id, "/dashboard/withdrawals", {
      method: "POST",
      body,
      idem: "k-1",
      ...o,
    })
  );

describe("PUT payout-minimum", () => {
  test("sets the minimum through the npo update path", async () => {
    const id = await hosted({ payout_minimum: 100 });

    const r = await json(await put_min(id, { minimum_minor: 25000 }));

    expect(r).toMatchObject({
      status: 200,
      cc: "no-store",
      body: { payout_minimum_minor: 25000 },
    });
    expect((await ledger(id)).payout_minimum).toBe(250);
  });

  test("the same value again answers the same", async () => {
    const id = await hosted({ payout_minimum: 100 });

    await put_min(id, { minimum_minor: 25000 });
    const r = await json(await put_min(id, { minimum_minor: 25000 }));

    expect(r).toMatchObject({
      status: 200,
      body: { payout_minimum_minor: 25000 },
    });
  });

  test("below Platform's minimum is refused with it, and writes nothing", async () => {
    const id = await hosted({ payout_minimum: 100 });

    const r = await json(await put_min(id, { minimum_minor: 4999 }));

    expect(r.status).toBe(422);
    expect(r.body.code).toBe("below_minimum");
    expect(r.body.minimum_minor).toBe(5000);
    expect((await ledger(id)).payout_minimum).toBe(100);
  });

  test("a missing or non-integer minimum is a 400 naming the field", async () => {
    const id = await hosted();

    for (const body of [{}, { minimum_minor: 12.5 }, { minimum_minor: "50" }]) {
      const r = await json(await put_min(id, body));
      expect(r.status).toBe(400);
      expect(r.body.code).toBe("invalid_request");
      expect(r.body.errors[0].path).toBe("minimum_minor");
      // the caller's own value is never quoted back
      expect(r.body.errors[0].message).toBe("is not valid");
      expect(JSON.stringify(r.body)).not.toContain('"50"');
    }

    const extra = await json(
      await put_min(id, { minimum_minor: 25000, extra: 1 })
    );
    expect(extra.status).toBe(400);
    expect(extra.body.code).toBe("invalid_request");
  });

  test("another method does not exist here", async () => {
    const id = await hosted();

    const r = await json(
      await payout_minimum.action(
        site_write(id, "/dashboard/payout-minimum", {
          method: "POST",
          body: { minimum_minor: 25000 },
        })
      )
    );

    expect(r.status).toBe(404);
    expect(r.body.code).toBe("not_found");
  });
});

describe("POST transfers", () => {
  test("savings to investments moves the amount and answers the balances it leaves", async () => {
    const id = await hosted({ liq: 100, cash: 5 });
    await seed_fund_price();

    const r = await json(
      await transfer(id, { from: "savings", amount_minor: 3000 })
    );

    expect(r.status).toBe(201);
    expect(r.cc).toBe("no-store");
    expect(r.body.transfer).toMatchObject({
      account: "savings",
      other: "investments",
      direction: "out",
      kind: "transfer",
      status: "final",
      amount_minor: 3000,
    });
    expect(r.body.balances).toEqual({
      grants_minor: 500,
      savings_minor: 7000,
      investments_minor: 3000,
    });
    const after = await ledger(id);
    expect(after).toMatchObject({ liq: 70, lock_units: 3 });
    expect(after.txs).toHaveLength(2);
  });

  test("a replay answers 200 with the first answer and moves nothing again", async () => {
    const id = await hosted({ liq: 100 });
    await seed_fund_price();
    const body = { from: "savings", amount_minor: 3000 };

    const first = await json(await transfer(id, body));
    const replay = await json(await transfer(id, body));

    expect(replay.status).toBe(200);
    expect(replay.body).toEqual(first.body);
    const after = await ledger(id);
    expect(after).toMatchObject({ liq: 70, lock_units: 3 });
    expect(after.txs).toHaveLength(2);
  });

  test("the same key with another body is a conflict", async () => {
    const id = await hosted({ liq: 100 });
    await seed_fund_price();

    await transfer(id, { from: "savings", amount_minor: 3000 });
    const r = await json(
      await transfer(id, { from: "savings", amount_minor: 3001 })
    );

    expect(r.status).toBe(409);
    expect(r.body.code).toBe("idempotency_conflict");
    expect((await ledger(id)).liq).toBe(70);
  });

  test("the same key on another operation is a conflict, even with the same body", async () => {
    const id = await hosted({ liq: 100 });
    await seed_fund_price();
    const body = { from: "savings", amount_minor: 3000 };

    await transfer(id, body);
    const r = await json(await withdraw(id, body));

    expect(r.status).toBe(409);
    expect(r.body.code).toBe("idempotency_conflict");
    expect((await ledger(id)).payouts).toHaveLength(0);
  });

  test("a claim still running answers 409 with retry-after", async () => {
    const id = await hosted({ liq: 100 });
    await seed_fund_price();
    await db()
      .insert(partner_dashboard_idempotency)
      .values({
        npo_id: id,
        idem_key: "k-1",
        request_hash: request_hash_of("transfers", {
          from: "savings",
          amount_minor: 3000,
        }),
        status: "pending",
        created_at: NOW,
      });

    const r = await json(
      await transfer(id, { from: "savings", amount_minor: 3000 })
    );

    expect(r.status).toBe(409);
    expect(r.body.code).toBe("idempotency_conflict");
    expect(r.retry_after).toBe("5");
    expect((await ledger(id)).txs).toHaveLength(0);
  });

  test("a stale claim is taken over and the write runs", async () => {
    const id = await hosted({ liq: 100 });
    await seed_fund_price();
    await db()
      .insert(partner_dashboard_idempotency)
      .values({
        npo_id: id,
        idem_key: "k-1",
        request_hash: request_hash_of("transfers", {
          from: "savings",
          amount_minor: 3000,
        }),
        status: "pending",
        created_at: "2026-11-25T09:00:00.000Z",
      });

    const r = await json(
      await transfer(id, { from: "savings", amount_minor: 3000 })
    );

    expect(r.status).toBe(201);
    expect((await ledger(id)).liq).toBe(70);
  });

  // the pglite harness serializes whole transactions, so these two races
  // pin the write-once and no-overdraw outcomes, not lock contention
  test("two takeovers racing one stale claim write once: one 201, one replayed 200", async () => {
    const id = await hosted({ liq: 100 });
    await seed_fund_price();
    await db()
      .insert(partner_dashboard_idempotency)
      .values({
        npo_id: id,
        idem_key: "k-1",
        request_hash: request_hash_of("transfers", {
          from: "savings",
          amount_minor: 3000,
        }),
        status: "pending",
        created_at: "2026-11-25T09:00:00.000Z",
      });
    const body = { from: "savings", amount_minor: 3000 };

    const both = await Promise.all([transfer(id, body), transfer(id, body)]);
    const rs = await Promise.all(both.map((r) => json(r)));

    expect(rs.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(rs[0]!.body).toEqual(rs[1]!.body);
    const after = await ledger(id);
    expect(after.liq).toBe(70);
    expect(after.txs).toHaveLength(2);
  });

  test("two keys racing to overdraw one balance: one lands, one is refused", async () => {
    const id = await hosted({ liq: 100 });
    await seed_fund_price();
    const body = { from: "savings", amount_minor: 6000 };

    const both = await Promise.all([
      transfer(id, body, { idem: "k-a" }),
      transfer(id, body, { idem: "k-b" }),
    ]);
    const rs = await Promise.all(both.map((r) => json(r)));

    expect(rs.map((r) => r.status).sort()).toEqual([201, 422]);
    expect(rs.find((r) => r.status === 422)!.body.detail).toBe(
      "amount exceeds balance"
    );
    const after = await ledger(id);
    expect(after.liq).toBe(40);
    expect(after.txs).toHaveLength(2);
  });

  test("a takeover's answer gets its own full day to replay in", async () => {
    const id = await hosted({ liq: 100 });
    await seed_fund_price();
    await db()
      .insert(partner_dashboard_idempotency)
      .values({
        npo_id: id,
        idem_key: "k-1",
        request_hash: request_hash_of("transfers", {
          from: "savings",
          amount_minor: 3000,
        }),
        status: "pending",
        created_at: "2026-11-25T08:00:00.000Z",
      });
    const body = { from: "savings", amount_minor: 3000 };

    const first = await json(await transfer(id, body));
    expect(first.status).toBe(201);

    // 23 hours on, the answer is still inside its day: the replay runs
    // from when it was stored, not from the dead claim's 08:00
    vi.setSystemTime(new Date("2026-11-26T09:00:00.000Z"));
    const replay = await json(await transfer(id, body));

    expect(replay.status).toBe(200);
    expect(replay.body).toEqual(first.body);
    expect((await ledger(id)).txs).toHaveLength(2);
  });

  test("a write clears every row past its day, not only its own key's", async () => {
    const a = await hosted({ liq: 100, registration_number: "EIN-WRITES-X1" });
    const b = await hosted({ liq: 100, registration_number: "EIN-WRITES-X2" });
    await seed_fund_price();
    const seed_claim = (npo_id: number, key: string, created_at: string) =>
      db()
        .insert(partner_dashboard_idempotency)
        .values({
          npo_id,
          idem_key: key,
          request_hash: request_hash_of("transfers", {
            from: "savings",
            amount_minor: 100,
          }),
          status: "stored",
          response_status: 201,
          response_body: { old: true },
          created_at,
        });
    await seed_claim(b, "k-old", "2026-11-23T10:00:00.000Z");
    await seed_claim(b, "k-fresh", NOW);

    const r = await json(
      await transfer(a, { from: "savings", amount_minor: 3000 })
    );

    expect(r.status).toBe(201);
    const left = await db()
      .select({ idem_key: partner_dashboard_idempotency.idem_key })
      .from(partner_dashboard_idempotency)
      .where(eq(partner_dashboard_idempotency.npo_id, b));
    expect(left).toEqual([{ idem_key: "k-fresh" }]);
  });

  test("a stored answer past its day no longer holds the key", async () => {
    const id = await hosted({ liq: 100 });
    await seed_fund_price();
    await db()
      .insert(partner_dashboard_idempotency)
      .values({
        npo_id: id,
        idem_key: "k-1",
        request_hash: request_hash_of("transfers", {
          from: "savings",
          amount_minor: 3000,
        }),
        status: "stored",
        response_status: 201,
        response_body: { stale: true },
        created_at: "2026-11-23T10:00:00.000Z",
      });

    const r = await json(
      await transfer(id, { from: "savings", amount_minor: 3000 })
    );

    expect(r.status).toBe(201);
    expect(r.body.transfer.amount_minor).toBe(3000);
    expect((await ledger(id)).liq).toBe(70);
  });

  test("no Idempotency-Key is a 400 naming the header", async () => {
    const id = await hosted({ liq: 100 });
    await seed_fund_price();

    const r = await json(
      await transfer(
        id,
        { from: "savings", amount_minor: 3000 },
        { idem: null }
      )
    );

    expect(r.status).toBe(400);
    expect(r.body.code).toBe("invalid_request");
    expect(r.body.errors[0].path).toBe("Idempotency-Key");
    expect((await ledger(id)).txs).toHaveLength(0);
  });

  test("more than the balance is refused in the dashboard's words, and the key is free", async () => {
    const id = await hosted({ liq: 100 });
    await seed_fund_price();

    const r = await json(
      await transfer(id, { from: "savings", amount_minor: 10001 })
    );

    expect(r.status).toBe(422);
    expect(r.body.code).toBe("unprocessable");
    expect(r.body.detail).toBe("amount exceeds balance");
    expect((await ledger(id)).txs).toHaveLength(0);

    const fixed = await json(
      await transfer(id, { from: "savings", amount_minor: 3000 })
    );
    expect(fixed.status).toBe(201);
  });

  test("a zero or negative amount is refused in the dashboard's words", async () => {
    const id = await hosted({ liq: 100 });
    await seed_fund_price();

    for (const amount_minor of [0, -3000]) {
      const r = await json(
        await transfer(id, { from: "savings", amount_minor })
      );
      expect(r.status).toBe(422);
      expect(r.body.detail).toBe("amount must be greater than 0");
    }
    expect((await ledger(id)).txs).toHaveLength(0);
  });

  test("a malformed body is a 400, and a body that is not JSON says so", async () => {
    const id = await hosted({ liq: 100 });
    await seed_fund_price();

    for (const body of [
      { from: "checking", amount_minor: 100 },
      { from: "savings" },
      { from: "savings", amount_minor: 1.5 },
      { amount_minor: 100 },
    ]) {
      const r = await json(await transfer(id, body));
      expect(r.status).toBe(400);
      expect(r.body.code).toBe("invalid_request");
    }

    const not_json = await json(
      await transfers.action(
        site_write(id, "/dashboard/transfers", {
          method: "POST",
          body: "not json",
          idem: "k-1",
        })
      )
    );
    expect(not_json.status).toBe(400);
    expect(not_json.body.detail).toBe("The body is not JSON.");
    expect((await ledger(id)).txs).toHaveLength(0);
  });

  test("an over-long Idempotency-Key is a 400, and 255 characters is taken", async () => {
    const id = await hosted({ liq: 100 });
    await seed_fund_price();

    const long = await json(
      await transfer(
        id,
        { from: "savings", amount_minor: 100 },
        { idem: "k".repeat(256) }
      )
    );
    expect(long.status).toBe(400);
    expect(long.body.errors[0].path).toBe("Idempotency-Key");
    expect(JSON.stringify(long.body)).not.toContain("k".repeat(256));

    const edge = await json(
      await transfer(
        id,
        { from: "savings", amount_minor: 100 },
        { idem: "k".repeat(255) }
      )
    );
    expect(edge.status).toBe(201);
  });

  test("a running claim for another body is a conflict, with no retry-after", async () => {
    const id = await hosted({ liq: 100 });
    await seed_fund_price();
    await db()
      .insert(partner_dashboard_idempotency)
      .values({
        npo_id: id,
        idem_key: "k-1",
        request_hash: request_hash_of("transfers", {
          from: "savings",
          amount_minor: 9999,
        }),
        status: "pending",
        created_at: NOW,
      });

    const r = await json(
      await transfer(id, { from: "savings", amount_minor: 3000 })
    );

    expect(r.status).toBe(409);
    expect(r.body.code).toBe("idempotency_conflict");
    expect(r.retry_after).toBeNull();
    expect((await ledger(id)).txs).toHaveLength(0);
  });

  test("a stale claim for another body is still a conflict, never a takeover", async () => {
    const id = await hosted({ liq: 100 });
    await seed_fund_price();
    await db()
      .insert(partner_dashboard_idempotency)
      .values({
        npo_id: id,
        idem_key: "k-1",
        request_hash: request_hash_of("transfers", {
          from: "savings",
          amount_minor: 9999,
        }),
        status: "pending",
        created_at: "2026-11-25T09:00:00.000Z",
      });

    const r = await json(
      await transfer(id, { from: "savings", amount_minor: 3000 })
    );

    expect(r.status).toBe(409);
    expect(r.body.code).toBe("idempotency_conflict");
    expect((await ledger(id)).txs).toHaveLength(0);
  });

  test("an empty Idempotency-Key is a 400 naming the header", async () => {
    const id = await hosted({ liq: 100 });
    await seed_fund_price();

    const r = await json(
      await transfer(id, { from: "savings", amount_minor: 100 }, { idem: "" })
    );

    expect(r.status).toBe(400);
    expect(r.body.errors[0].path).toBe("Idempotency-Key");
  });

  test("the same key on two nonprofits is two writes, not one", async () => {
    const a = await hosted({ liq: 100, registration_number: "EIN-WRITES-K1" });
    const b = await hosted({ liq: 100, registration_number: "EIN-WRITES-K2" });
    await seed_fund_price();
    const body = { from: "savings", amount_minor: 3000 };

    const ra = await json(await transfer(a, body));
    // each savings-to-investments move appends a fund log at its own instant
    vi.setSystemTime(new Date("2026-11-25T10:00:01.000Z"));
    const rb = await json(await transfer(b, body));

    expect(ra.status).toBe(201);
    expect(rb.status).toBe(201);
    expect(rb.body.transfer.id).not.toBe(ra.body.transfer.id);
    expect((await ledger(a)).liq).toBe(70);
    expect((await ledger(b)).liq).toBe(70);
  });

  test("investments to savings goes pending and credits nothing yet", async () => {
    const id = await hosted({ liq: 50, lock_units: 10 });
    await seed_fund_price();

    const r = await json(
      await transfer(id, { from: "investments", amount_minor: 3000 })
    );

    expect(r.status).toBe(201);
    expect(r.body.transfer).toMatchObject({
      account: "investments",
      other: "savings",
      status: "pending",
      amount_minor: 3000,
    });
    expect(r.body.balances).toMatchObject({
      savings_minor: 5000,
      investments_minor: 7000,
    });
    const after = await ledger(id);
    expect(after).toMatchObject({ liq: 50, lock_units: 7 });
    expect(after.txs).toHaveLength(1);
  });
});

describe("POST withdrawals", () => {
  test("a savings withdrawal makes its pending payout at once", async () => {
    const id = await hosted({ liq: 100, cash: 10 });
    await seed_fund_price();

    const r = await json(
      await withdraw(id, { from: "savings", amount_minor: 4000 })
    );

    expect(r.status).toBe(201);
    expect(r.body.withdrawal).toMatchObject({
      account: "savings",
      kind: "grant",
      direction: "out",
      status: "final",
      amount_minor: 4000,
    });
    expect(r.body.payout).toMatchObject({
      source: "savings",
      status: "pending",
      amount_minor: 4000,
    });
    expect(r.body.balances).toMatchObject({
      grants_minor: 5000,
      savings_minor: 6000,
    });
    const after = await ledger(id);
    expect(after).toMatchObject({ liq: 60, cash: 50 });
    expect(after.payouts).toHaveLength(1);
    expect(after.payouts[0]!.id).toBe(r.body.payout.id);
  });

  test("a savings withdrawal replayed makes no second payout", async () => {
    const id = await hosted({ liq: 100 });
    await seed_fund_price();
    const body = { from: "savings", amount_minor: 4000 };

    const first = await json(await withdraw(id, body));
    const replay = await json(await withdraw(id, body));

    expect(replay.status).toBe(200);
    expect(replay.body).toEqual(first.body);
    expect((await ledger(id)).payouts).toHaveLength(1);
  });

  test("an investments withdrawal goes pending with no payout", async () => {
    const id = await hosted({ liq: 50, lock_units: 10 });
    await seed_fund_price();

    const r = await json(
      await withdraw(id, { from: "investments", amount_minor: 3000 })
    );

    expect(r.status).toBe(201);
    expect(r.body.withdrawal).toMatchObject({
      account: "investments",
      status: "pending",
      amount_minor: 3000,
    });
    expect(r.body.payout).toBeUndefined();
    const after = await ledger(id);
    expect(after).toMatchObject({ liq: 50, lock_units: 7 });
    expect(after.payouts).toHaveLength(0);
  });

  test("more than the balance is refused and writes nothing", async () => {
    const id = await hosted({ liq: 100 });
    await seed_fund_price();

    const r = await json(
      await withdraw(id, { from: "savings", amount_minor: 10001 })
    );

    expect(r.status).toBe(422);
    expect(r.body.detail).toBe("amount exceeds balance");
    const after = await ledger(id);
    expect(after.txs).toHaveLength(0);
    expect(after.payouts).toHaveLength(0);

    const fixed = await json(
      await withdraw(id, { from: "savings", amount_minor: 4000 })
    );
    expect(fixed.status).toBe(201);
  });

  test("a malformed withdrawal body is a 400, and another method does not exist", async () => {
    const id = await hosted({ liq: 100 });
    await seed_fund_price();

    const r = await json(
      await withdraw(id, { from: "checking", amount_minor: 100 })
    );
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("invalid_request");

    const put = await json(
      await withdrawals.action(
        site_write(id, "/dashboard/withdrawals", {
          method: "PUT",
          body: { from: "savings", amount_minor: 100 },
          idem: "k-1",
        })
      )
    );
    expect(put.status).toBe(404);
    expect(put.body.code).toBe("not_found");
  });
});

describe("the idempotency claim and its write commit together", () => {
  test("a handler that fails after writing rolls the write back and keeps the claim for a takeover", async () => {
    const id = await hosted({ liq: 100 });
    const hash = request_hash_of("transfers", {
      from: "savings",
      amount_minor: 3000,
    });

    await expect(
      with_dashboard_idempotency(
        db() as never,
        id,
        "k-boom",
        hash,
        async (tx) => {
          await tx.update(npos).set({ liq: 0 }).where(eq(npos.id, id));
          throw new Error("boom");
        }
      )
    ).rejects.toThrow("boom");

    expect((await ledger(id)).liq).toBe(100);
    const claims = await db()
      .select()
      .from(partner_dashboard_idempotency)
      .where(eq(partner_dashboard_idempotency.npo_id, id));
    expect(claims).toHaveLength(1);
    expect(claims[0]!.status).toBe("pending");

    // the claim is fresh: the same request is told to wait, not run again
    await db()
      .update(partner_dashboard_idempotency)
      .set({ created_at: NOW })
      .where(eq(partner_dashboard_idempotency.npo_id, id));
    const waiting = await json(
      await with_dashboard_idempotency(
        db() as never,
        id,
        "k-boom",
        hash,
        async () => ({ status: 201, body: { ok: true } })
      )
    );
    expect(waiting.status).toBe(409);
    expect(waiting.retry_after).toBe("5");

    // once the claim is stale a takeover runs it, exactly once
    await db()
      .update(partner_dashboard_idempotency)
      .set({ created_at: "2026-11-25T09:00:00.000Z" })
      .where(eq(partner_dashboard_idempotency.npo_id, id));
    const retry = await json(
      await with_dashboard_idempotency(
        db() as never,
        id,
        "k-boom",
        hash,
        async () => ({ status: 201, body: { ok: true } })
      )
    );
    expect(retry).toMatchObject({ status: 201, body: { ok: true } });
  });

  test("a handler that writes and then refuses commits neither", async () => {
    const id = await hosted({ liq: 100 });
    const hash = request_hash_of("transfers", {
      from: "savings",
      amount_minor: 3000,
    });

    const refused = await with_dashboard_idempotency(
      db() as never,
      id,
      "k-refuse",
      hash,
      async (tx) => {
        await tx.update(npos).set({ liq: 0 }).where(eq(npos.id, id));
        return new Response("no", { status: 422 });
      }
    );

    expect(refused.status).toBe(422);
    expect((await ledger(id)).liq).toBe(100);
    const claims = await db()
      .select()
      .from(partner_dashboard_idempotency)
      .where(eq(partner_dashboard_idempotency.npo_id, id));
    expect(claims).toHaveLength(0);
  });

  test("a 5xx refusal keeps the claim: the same request is told to wait, not run again", async () => {
    const id = await hosted({ liq: 100 });
    const hash = request_hash_of("transfers", {
      from: "savings",
      amount_minor: 3000,
    });

    const failed = await with_dashboard_idempotency(
      db() as never,
      id,
      "k-down",
      hash,
      async (tx) => {
        await tx.update(npos).set({ liq: 0 }).where(eq(npos.id, id));
        return new Response("x", { status: 503 });
      }
    );

    expect(failed.status).toBe(503);
    expect((await ledger(id)).liq).toBe(100);
    const claims = await db()
      .select()
      .from(partner_dashboard_idempotency)
      .where(eq(partner_dashboard_idempotency.npo_id, id));
    expect(claims).toHaveLength(1);
    expect(claims[0]!.status).toBe("pending");

    await db()
      .update(partner_dashboard_idempotency)
      .set({ created_at: NOW })
      .where(eq(partner_dashboard_idempotency.npo_id, id));
    const waiting = await json(
      await with_dashboard_idempotency(
        db() as never,
        id,
        "k-down",
        hash,
        async () => ({ status: 201, body: { ok: true } })
      )
    );
    expect(waiting.status).toBe(409);
    expect(waiting.retry_after).toBe("5");
  });
});

describe("the member gate on writes", () => {
  test("a member without money access is forbidden on every write", async () => {
    const id = await hosted({ liq: 100 }, [
      { email: "pat@example.org", money: false },
    ]);
    await seed_fund_price();

    for (const r of [
      await json(await put_min(id, { minimum_minor: 25000 })),
      await json(await transfer(id, { from: "savings", amount_minor: 100 })),
      await json(await withdraw(id, { from: "savings", amount_minor: 100 })),
    ]) {
      expect(r.status).toBe(403);
      expect(r.body.code).toBe("member_forbidden");
    }
    expect((await ledger(id)).txs).toHaveLength(0);
  });

  test("no member header is a 400 naming it", async () => {
    const id = await hosted({ liq: 100 });
    await seed_fund_price();

    const r = await json(
      await transfer(
        id,
        { from: "savings", amount_minor: 100 },
        { member: null }
      )
    );

    expect(r.status).toBe(400);
    expect(r.body.errors[0].path).toBe("Better-Giving-Member");

    // the member is checked before the idempotency key: with both missing,
    // the member's 400 is the answer
    const both = await json(
      await transfer(
        id,
        { from: "savings", amount_minor: 100 },
        { member: null, idem: null }
      )
    );
    expect(both.status).toBe(400);
    expect(both.body.errors[0].path).toBe("Better-Giving-Member");
  });

  test("a nonprofit with no hosted site has no valid key", async () => {
    const npo = (await seed_npo(db(), { liq: 100 }))!;
    await seed_fund_price();

    const r = await json(
      await transfer(npo.id, { from: "savings", amount_minor: 100 })
    );

    expect(r.status).toBe(401);
    expect(r.body.code).toBe("key_invalid");
    expect((await ledger(npo.id)).txs).toHaveLength(0);
  });

  test("a write touches only the key's nonprofit", async () => {
    const a = await hosted({ liq: 100, registration_number: "EIN-WRITES-A" });
    const b = await hosted({ liq: 100, registration_number: "EIN-WRITES-B" });
    await seed_fund_price();

    const named = await json(
      await transfer(a, { from: "savings", amount_minor: 100, npo_id: b })
    );
    expect(named.status).toBe(400);

    const r = await json(
      await transfer(a, { from: "savings", amount_minor: 3000 })
    );
    expect(r.status).toBe(201);
    expect((await ledger(a)).liq).toBe(70);
    const other = await ledger(b);
    expect(other.liq).toBe(100);
    expect(other.txs).toHaveLength(0);
  });

  test("the reads' methods do not exist on the write routes", async () => {
    const id = await hosted({ liq: 100 });

    const got = await json(
      await transfers.loader(
        site_write(id, "/dashboard/transfers", { method: "GET" })
      )
    );
    expect(got.status).toBe(404);

    for (const [mod, path] of [
      [withdrawals, "/dashboard/withdrawals"],
      [payout_minimum, "/dashboard/payout-minimum"],
    ] as const) {
      const r = await json(
        await mod.loader(site_write(id, path, { method: "GET" }))
      );
      expect(r.status).toBe(404);
      expect(r.body.code).toBe("not_found");
    }

    const put = await json(
      await transfers.action(
        site_write(id, "/dashboard/transfers", {
          method: "PUT",
          body: { from: "savings", amount_minor: 100 },
          idem: "k-1",
        })
      )
    );
    expect(put.status).toBe(404);
    expect(put.body.code).toBe("not_found");
  });
});
