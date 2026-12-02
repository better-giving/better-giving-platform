import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import type { DbOrTx } from "$/pg/queries/helpers";
import { user_update } from "$/pg/queries/user";
import { user } from "$/pg/schema/auth";
import { create_test_db, type TestDb } from "$/pg/test-utils/pglite";
import { account_of } from "./account";
import type { AuthUser } from "./middleware";

const as_db = (x: unknown) => x as DbOrTx;

const EMAIL = "ada@test.com";
// the session user as the cookie cache holds it: the signup name
const session_user = { email: EMAIL, name: "Ada Lovelace" } as AuthUser;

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

describe("account_of", () => {
  test("names the account from the profile row, not the session", async () => {
    // the session still holds the signup name; the row is what counts
    await test_db.db
      .update(user)
      .set({ first_name: "Ada", last_name: "Byron" });
    expect(await account_of(session_user, as_db(test_db.db))).toEqual({
      name: "Ada Byron",
      email: EMAIL,
    });
  });

  test("a renamed account shows the new name after save, though the session still holds the old one", async () => {
    await user_update(
      EMAIL,
      { first_name: "Augusta", last_name: "King" },
      as_db(test_db.db)
    );
    expect(await account_of(session_user, as_db(test_db.db))).toEqual({
      name: "Augusta King",
      email: EMAIL,
    });
  });

  test("an account with no name anywhere is labelled by its address", async () => {
    await test_db.db.update(user).set({ first_name: "", last_name: "" });
    const nameless = { ...session_user, name: "" } as AuthUser;
    expect((await account_of(nameless, as_db(test_db.db))).name).toBe(EMAIL);
  });
});
