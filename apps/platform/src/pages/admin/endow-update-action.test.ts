import { eq } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { npo_slug_history, npo_status_audit, npos } from "$/pg/schema/npo";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const collide = vi.hoisted(() => ({ on: false }));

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
vi.mock("#/.server/toast", () => ({
  dataWithSuccess: vi.fn((d: unknown) => d),
}));
vi.mock("$/pg/queries/npo", async (importOriginal) => {
  const actual = await importOriginal<typeof import("$/pg/queries/npo")>();
  return {
    ...actual,
    npo_slug_taken: async (slug: string) => {
      if (collide.on) return false;
      return actual.npo_slug_taken(slug);
    },
  };
});

import { admin_ctx, user_ctx } from "#/.server/auth";
import { create_test_db } from "$/pg/test-utils/pglite";
import { endowUpdate } from "./endow-update-action";

const db = () => test_db.current!.db;
const action = endowUpdate({ success: "Organization updated" });

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  collide.on = false;
  await db().delete(npo_status_audit);
  await db().delete(npo_slug_history);
  await db().delete(npos);
});

async function seed(label: string, slug?: string) {
  const [row] = await db()
    .insert(npos)
    .values({
      registration_number: `EIN-${label}`,
      name: "Slug NPO",
      endow_designation: "Charity",
      overview_pt: "[]",
      hq_country: "United States",
      tagline: "before",
      ...(slug ? { slug } : {}),
    })
    .returning();
  return row!;
}

async function save(npo_id: number, slug: string) {
  return (action as any)({
    request: new Request("http://localhost/admin/1/organization", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug }),
    }),
    params: { id: String(npo_id) },
    context: {
      get: (key: unknown) => (key === admin_ctx ? npo_id : undefined),
    },
  });
}

async function stored_slug(id: number) {
  const [saved] = await db()
    .select({ slug: npos.slug })
    .from(npos)
    .where(eq(npos.id, id));
  return saved?.slug;
}

describe("endowUpdate slug collision", () => {
  test("a slug another organization already holds is a 400", async () => {
    await seed("holder", "shared");
    const other = await seed("other");
    collide.on = true;

    const res = await save(other.id, "shared");

    expect(res.init.status).toBe(400);
    expect(res.data).toEqual({
      ok: false,
      error: "Slug shared is already taken",
    });
    expect(await stored_slug(other.id)).toBeNull();
  });

  test("a slug that differs only by case is a 400", async () => {
    await seed("holder", "shared");
    const other = await seed("other");
    collide.on = true;

    const res = await save(other.id, "Shared");

    expect(res.init.status).toBe(400);
    expect(res.data).toEqual({
      ok: false,
      error: "Slug Shared is already taken",
    });
    expect(await stored_slug(other.id)).toBeNull();
  });
});

test("a deleted organization's former slug is a 400", async () => {
  const holder = await seed("holder", "renamed");
  await db()
    .insert(npo_slug_history)
    .values({ slug: "before", npo_id: holder.id });
  await db().delete(npos).where(eq(npos.id, holder.id));
  const other = await seed("other");

  const res = await save(other.id, "Before");

  expect(res.init.status).toBe(400);
  expect(await stored_slug(other.id)).toBeNull();
});

describe("endowUpdate registration_number collision", () => {
  test("a registration number another organization holds is a 400", async () => {
    await db().insert(npos).values({
      registration_number: "123456789",
      name: "Holder NPO",
      endow_designation: "Charity",
      overview_pt: "[]",
      hq_country: "United States",
    });
    const [other] = await db()
      .insert(npos)
      .values({
        registration_number: "987654321",
        name: "Other NPO",
        endow_designation: "Charity",
        overview_pt: "[]",
        hq_country: "United States",
      })
      .returning();

    const res = await (action as any)({
      request: new Request(`http://localhost/admin/${other!.id}/organization`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ registration_number: "123456789" }),
      }),
      params: { id: String(other!.id) },
      context: {
        get: (key: unknown) => (key === admin_ctx ? other!.id : undefined),
      },
    });

    expect(res.init.status).toBe(400);
    expect(res.data).toEqual({
      ok: false,
      error:
        "Another organization already uses this number. If it's yours, email hi@better.giving.",
    });
    const [saved] = await db()
      .select({ registration_number: npos.registration_number })
      .from(npos)
      .where(eq(npos.id, other!.id));
    expect(saved?.registration_number).toBe("987654321");
  });

  test("accepts a punctuated international registration number and rejects an invalid one", async () => {
    const [npo] = await db()
      .insert(npos)
      .values({
        registration_number: "987654321",
        name: "Kenya NPO",
        endow_designation: "Charity",
        overview_pt: "[]",
        hq_country: "Kenya",
      })
      .returning();

    const ok = await (action as any)({
      request: new Request(`http://localhost/admin/${npo!.id}/organization`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          registration_number: "OP.218/051/20-123/4567",
        }),
      }),
      params: { id: String(npo!.id) },
      context: {
        get: (key: unknown) => (key === admin_ctx ? npo!.id : undefined),
      },
    });
    expect(ok).toEqual({ ok: true });

    const bad = await (action as any)({
      request: new Request(`http://localhost/admin/${npo!.id}/organization`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ registration_number: "---" }),
      }),
      params: { id: String(npo!.id) },
      context: {
        get: (key: unknown) => (key === admin_ctx ? npo!.id : undefined),
      },
    });
    expect(bad.init.status).toBe(400);

    const [saved] = await db()
      .select({ registration_number: npos.registration_number })
      .from(npos)
      .where(eq(npos.id, npo!.id));
    expect(saved?.registration_number).toBe("OP.218/051/20-123/4567");
  });
});

describe("endowUpdate status audit", () => {
  const post_update = (
    npo_id: number,
    body: object,
    user?: { email: string }
  ) =>
    (action as any)({
      request: new Request(`http://localhost/admin/${npo_id}/organization`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      params: { id: String(npo_id) },
      context: {
        get: (key: unknown) =>
          key === admin_ctx ? npo_id : key === user_ctx ? user : undefined,
      },
    });

  test("records the signed-in actor and source when published changes", async () => {
    const npo = await seed("pub-audit");
    await db().delete(npo_status_audit);

    const res = await post_update(
      npo.id,
      { published: true },
      { email: "ops@better.giving" }
    );
    expect(res).toEqual({ ok: true });

    const rows = await db()
      .select()
      .from(npo_status_audit)
      .where(eq(npo_status_audit.npo_id, npo.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      npo_id: npo.id,
      field: "published",
      old_value: false,
      new_value: true,
      actor: "ops@better.giving",
      source: "admin:endow-update",
    });
  });

  test("writes no audit row for unrelated fields or a no-op published write", async () => {
    const npo = await seed("pub-noop");
    await db().delete(npo_status_audit);

    await post_update(
      npo.id,
      { tagline: "after" },
      { email: "ops@better.giving" }
    );
    await post_update(
      npo.id,
      { published: false },
      { email: "ops@better.giving" }
    );

    const rows = await db()
      .select()
      .from(npo_status_audit)
      .where(eq(npo_status_audit.npo_id, npo.id));
    expect(rows).toEqual([]);
  });

  test("still logs source with null actor when user_ctx is absent", async () => {
    const npo = await seed("pub-no-actor");
    await db().delete(npo_status_audit);

    await post_update(npo.id, { published: true });

    const rows = await db()
      .select()
      .from(npo_status_audit)
      .where(eq(npo_status_audit.npo_id, npo.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      npo_id: npo.id,
      field: "published",
      old_value: false,
      new_value: true,
      actor: null,
      source: "admin:endow-update",
    });
  });
});
