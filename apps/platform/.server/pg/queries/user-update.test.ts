import { eq } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { user } from "../schema/auth";
import { create_test_db, type TestDb } from "../test-utils/pglite";
import type { DbOrTx } from "./helpers";
import { user_update } from "./user";

const as_db = (x: unknown) => x as DbOrTx;

const EMAIL = "ada@test.com";

let test_db: TestDb;

beforeAll(async () => {
  test_db = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db?.client.close();
});

beforeEach(async () => {
  await test_db.db.delete(user);
  await test_db.db.insert(user).values({
    id: "u-1",
    name: "Ada Lovelace",
    email: EMAIL,
    first_name: "Ada",
    last_name: "Lovelace",
    referral_code: "ADA-1",
  });
});

const name_of = async () =>
  (
    await test_db.db
      .select({ name: user.name })
      .from(user)
      .where(eq(user.email, EMAIL))
  )[0].name;

describe("user_update keeps the account's name in step with the profile", () => {
  test("a renamed profile is the name the account labels read", async () => {
    await user_update(
      EMAIL,
      { first_name: "Augusta", last_name: "King" },
      as_db(test_db.db)
    );
    expect(await name_of()).toBe("Augusta King");
  });

  test("a change to one half keeps the stored other half", async () => {
    await user_update(EMAIL, { first_name: "Augusta" }, as_db(test_db.db));
    expect(await name_of()).toBe("Augusta Lovelace");
    await user_update(EMAIL, { last_name: "King" }, as_db(test_db.db));
    expect(await name_of()).toBe("Augusta King");
  });

  test("an update that names neither half leaves the name alone", async () => {
    // a stored name that differs from the join, so a recompute would show
    await test_db.db
      .update(user)
      .set({ name: "Countess of Lovelace" })
      .where(eq(user.email, EMAIL));
    await user_update(EMAIL, { avatar_url: "a.png" }, as_db(test_db.db));
    expect(await name_of()).toBe("Countess of Lovelace");
  });
});
