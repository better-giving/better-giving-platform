import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { user } from "../schema/auth";
import { npos } from "../schema/npo";
import { user_npo_memberships } from "../schema/user";
import { create_test_db, type TestDb } from "../test-utils/pglite";
import {
  npo_by_regnum,
  npo_get,
  npo_name_search,
  npo_owned_by_regnum,
  npo_public,
  npo_search,
  npos_by_regnums,
  project_registration_number,
} from "./npo";

const current = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../db", () => ({
  db: new Proxy(
    {},
    { get: (_, prop) => (current.db as Record<PropertyKey, unknown>)[prop] }
  ),
}));

let test_db: TestDb;

beforeAll(async () => {
  test_db = await create_test_db();
  current.db = test_db.db;
}, 30_000);

afterAll(async () => {
  await test_db?.client.close();
});

beforeEach(async () => {
  await test_db.db.delete(npos);
});

function seed(
  registration_number: string,
  hq_country = "United States",
  name = registration_number
) {
  return test_db.db.insert(npos).values({
    registration_number,
    name,
    endow_designation: "Charity",
    overview_pt: "[]",
    hq_country,
  });
}

test("projects are discoverable by name without exposing the internal registration key", async () => {
  const key = project_registration_number();
  const [row] = await seed(key, "United States", "Clean Water").returning({
    id: npos.id,
  });
  const listing = await npo_get(row!.id);
  expect(npo_public(listing!).registration_number).toBe("");
  expect((await npo_name_search("Clean Water"))[0]?.registration_number).toBe(
    ""
  );
  const found = await npo_search({ query: "Clean Water" });
  expect(found.items.map((r) => r.registration_number)).toEqual([""]);
  expect((await npo_search({ query: "project:" })).items).toEqual([]);
  await seed("project:1042", "United States", "River House");
  const real = await npo_search({ query: "project:" });
  expect(real.items.map((r) => r.registration_number)).toEqual([
    "project:1042",
  ]);
});

describe("npo_owned_by_regnum", () => {
  test("an owned nonprofit stored under a project key is not matched by it", async () => {
    const key = "project:1234567a-abcd-4abc-8abc-abcdefabcdef";
    const [project] = await seed(key).returning({ id: npos.id });
    const [real] = await seed("12-3456789").returning({ id: npos.id });
    await test_db.db.insert(user).values({
      id: "owner-1",
      name: "Own Er",
      email: "owner-1@example.com",
      emailVerified: false,
      createdAt: new Date(),
      updatedAt: new Date(),
      first_name: "Own",
      last_name: "Er",
    });
    await test_db.db.insert(user_npo_memberships).values([
      { user_id: "owner-1", npo_id: project!.id },
      { user_id: "owner-1", npo_id: real!.id },
    ]);

    expect(await npo_owned_by_regnum(key, "United States")).toBeUndefined();
    expect(
      await npo_owned_by_regnum("12-3456789", "United States")
    ).toMatchObject({ id: real!.id });
  });
});

describe("npos_by_regnums", () => {
  test("a project's internal key is neither a registration number nor an EIN", async () => {
    const key = "project:1234567a-abcd-4abc-8abc-abcdefabcdef";
    await seed(key, "United States", "Clean Water");
    await seed("12-3456748", "United States", "Real EIN");

    const hits = await npos_by_regnums(["123456748"]);
    expect(hits.map((r) => r.name)).toEqual(["Real EIN"]);
    expect(await npo_by_regnum(key, "United States")).toBeUndefined();
    expect(await npo_by_regnum("12-3456748", "United States")).toMatchObject({
      name: "Real EIN",
    });
  });

  test("an empty list returns nothing and does not need a match", async () => {
    await seed("12-3456789");
    await expect(npos_by_regnums([])).resolves.toEqual([]);
  });

  test("a dashed stored EIN matches undashed digits", async () => {
    await seed("12-3456789", "United States", "Dashed");
    const rows = await npos_by_regnums(["123456789"]);
    expect(rows).toEqual([
      expect.objectContaining({
        name: "Dashed",
        registration_number: "12-3456789",
        hq_country: "United States",
      }),
    ]);
  });

  test("an undashed stored EIN matches itself", async () => {
    await seed("123456789", "United States", "Plain");
    const rows = await npos_by_regnums(["123456789"]);
    expect(rows.map((row) => row.name)).toEqual(["Plain"]);
  });

  test("a dashed argument matches a dashed stored EIN", async () => {
    await seed("12-3456789", "United States", "Dashed");
    const rows = await npos_by_regnums(["12-3456789"]);
    expect(rows.map((row) => row.registration_number)).toEqual(["12-3456789"]);
  });

  test("a non-US row with the same digits is absent", async () => {
    await seed("12-3456789", "Canada", "Abroad");
    await expect(npos_by_regnums(["123456789"])).resolves.toEqual([]);
  });

  test("a different EIN is absent", async () => {
    await seed("98-7654321", "United States", "Other");
    await expect(npos_by_regnums(["123456789"])).resolves.toEqual([]);
  });

  test("one call returns each matching US npo once", async () => {
    await seed("12-3456789", "United States", "First");
    await seed("111111111", "United States", "Second");
    await seed("98-7654321", "Canada", "Abroad");
    const rows = await npos_by_regnums([
      "123456789",
      "12-3456789",
      "111111111",
    ]);
    expect(rows.map((row) => row.name).sort()).toEqual(["First", "Second"]);
  });
});

describe("npos_by_regnums increments", () => {
  test("a match carries the npo's stored increments, null when unset", async () => {
    const increments = [{ value: "25", label: "Feed a child" }];
    await test_db.db.insert(npos).values({
      registration_number: "12-3456789",
      name: "With",
      endow_designation: "Charity",
      overview_pt: "[]",
      hq_country: "United States",
      increments,
    });
    await seed("98-7654321", "United States", "Without");

    const rows = await npos_by_regnums(["123456789", "987654321"]);
    const by_name = Object.fromEntries(rows.map((r) => [r.name, r.increments]));

    expect(by_name).toEqual({ With: increments, Without: null });
  });
});
