import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { seed_fund, seed_npo, seed_user } from "#/__tests__/fixtures/funds";
import { doc_args } from "#/__tests__/fixtures/route-args";
import { forms } from "$/pg/schema/form";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const session = vi.hoisted(() => ({ user: null as any }));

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
vi.mock("#/.server/auth", async () => ({
  ...(await import("$/auth/test-utils")).make_auth_mock(),
  get_session: vi.fn(async () => session),
}));
vi.mock("#/.server/toast", () => ({
  dataWithSuccess: vi.fn((_d: unknown, msg: string) => ({ toast: msg })),
  dataWithError: vi.fn((_d: unknown, msg: string) => ({ error: msg })),
}));

const { loader } = await import("./api");
const { create_test_db } = await import("$/pg/test-utils/pglite");

const db = () => test_db.current!.db;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

let n = 0;
/** a form owned by a fresh user, pointed at the given recipient; returns its
 * recipient_details as the edit loader computes them */
async function recipient_details_of(
  recipient: { npo_id: number } | { fund_id: string }
) {
  n++;
  const owner = await seed_user(db(), `owner${n}@test.com`);
  const id = `form-${n}`;
  await db()
    .insert(forms)
    .values({
      id,
      name: "Drive",
      owner_user_id: owner.id,
      recipient_npo_id: "npo_id" in recipient ? recipient.npo_id : null,
      recipient_fund_id: "fund_id" in recipient ? recipient.fund_id : null,
    });
  session.user = { id: owner.id, role: "user" };
  const d = await (loader as any)({
    ...doc_args(new Request(`https://app.test/forms/${id}/edit`)),
    params: { id },
    context: {},
  });
  return d.recipient_details;
}

/** a fund of the listed member npos; `sponsored`/`active` are per member */
async function fund_of(
  members: { sponsored: boolean; active?: boolean }[]
): Promise<string> {
  const creator = await seed_user(db(), `creator${++n}@test.com`);
  const npos = [];
  for (const m of members) {
    npos.push(
      await seed_npo(db(), {
        registration_number: `EIN-FE-${++n}`,
        fiscal_sponsored: m.sponsored,
        active: m.active ?? true,
      })
    );
  }
  const fund_id = crypto.randomUUID();
  await seed_fund(db(), {
    id: fund_id,
    name: "Shared fund",
    npo_owner: null,
    creator_id: creator.id,
    members: npos.map((x) => x.id),
  });
  return fund_id;
}

describe("form edit loader recipient_details", () => {
  it("a fund with a sponsored active member is fiscal_sponsored", async () => {
    const fund_id = await fund_of([{ sponsored: false }, { sponsored: true }]);

    expect(await recipient_details_of({ fund_id })).toMatchObject({
      name: "Shared fund",
      fiscal_sponsored: true,
    });
  });

  it("a fund with no sponsored member is not fiscal_sponsored", async () => {
    const fund_id = await fund_of([{ sponsored: false }, { sponsored: false }]);

    expect((await recipient_details_of({ fund_id })).fiscal_sponsored).toBe(
      false
    );
  });

  it("a fund whose only sponsored member is inactive is not fiscal_sponsored", async () => {
    const fund_id = await fund_of([
      { sponsored: false },
      { sponsored: true, active: false },
    ]);

    expect((await recipient_details_of({ fund_id })).fiscal_sponsored).toBe(
      false
    );
  });

  it("an npo recipient passes its own flag through", async () => {
    const sponsored = await seed_npo(db(), {
      registration_number: "EIN-FE-NPO-Y",
      name: "Sponsored",
      fiscal_sponsored: true,
      hide_bg_tip: true,
    });
    const plain = await seed_npo(db(), {
      registration_number: "EIN-FE-NPO-N",
      name: "Plain",
      fiscal_sponsored: false,
    });

    expect(await recipient_details_of({ npo_id: sponsored.id })).toEqual({
      name: "Sponsored",
      members: [],
      hide_bg_tip: true,
      fiscal_sponsored: true,
    });
    expect(
      (await recipient_details_of({ npo_id: plain.id })).fiscal_sponsored
    ).toBe(false);
  });
});
