import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));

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
vi.mock("#/.server/auth", async () =>
  (await import("$/auth/test-utils")).make_auth_mock()
);
vi.mock("#/.server/toast", () => ({ dataWithSuccess: vi.fn() }));

import { RouterContextProvider } from "react-router";
import { admin_ctx, user_ctx } from "#/.server/auth";
import { seed_npo } from "$/__tests__/fixtures/funds";
import { hosted_sites } from "$/pg/schema/hosted-sites";
import { create_test_db } from "$/pg/test-utils/pglite";
import { members } from "./api";

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

const db = () => test_db.current!.db;

const site_host_of = async (npo_id: number) => {
  const context = new RouterContextProvider();
  context.set(admin_ctx, npo_id);
  context.set(user_ctx, { id: "staff", email: "staff@bg.test" } as never);
  return (await members({ context } as never)).site_host;
};

describe("the members loader's site host", () => {
  it("is the site's host once the site has opened", async () => {
    const npo = await seed_npo(db(), { registration_number: "EIN-OPEN" });
    await db().insert(hosted_sites).values({
      npo_id: npo.id,
      label: "lantern-street",
      state: "live",
      ready_at: "2026-12-01T00:00:00.000Z",
      opened_at: "2026-12-01T00:00:00.000Z",
    });

    expect(await site_host_of(npo.id)).toBe("lantern-street.better.giving");
  });

  it("is null while the site has not opened yet", async () => {
    const npo = await seed_npo(db(), { registration_number: "EIN-SHUT" });
    await db().insert(hosted_sites).values({
      npo_id: npo.id,
      label: "harbor-light",
      state: "creating",
    });

    expect(await site_host_of(npo.id)).toBeNull();
  });

  it("is null for a nonprofit with no site", async () => {
    const npo = await seed_npo(db(), { registration_number: "EIN-NONE" });

    expect(await site_host_of(npo.id)).toBeNull();
  });
});
