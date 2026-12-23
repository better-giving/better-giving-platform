import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { TestDb } from "$/pg/test-utils/pglite";

// --- hoisted refs ---

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));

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

// --- imports (after mocks) ---

import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { betterAuth } from "better-auth/minimal";
import { eq } from "drizzle-orm";
import { seed_password_user } from "#/__tests__/fixtures/password-user";
import { referral_id } from "#/helpers/referral";
import { reset_rate_limits } from "$/auth/rate-limit";
import * as schema from "$/pg/schema";
import { account, session, user as user_table } from "$/pg/schema/auth";
import { create_test_db } from "$/pg/test-utils/pglite";
import { auth_options } from "./options";
import { is_sign_in_throttled } from "./sign-in";

const BASE_URL = "http://localhost:4200";
const VICTIM = "victim@example.com";
const RIGHT_PW = "Correct-horse-1";
const THROTTLED = "Too many sign-in attempts. Try again in a few minutes.";

let auth: ReturnType<typeof make_auth>;
const make_auth = (db: TestDb["db"]) => {
  const base = auth_options({ send_login_link: async () => {}, referral_id });
  return betterAuth({
    ...base,
    secret: "test-secret-at-least-32-characters-long!!",
    baseURL: BASE_URL,
    basePath: "/api/auth",
    database: drizzleAdapter(db, { provider: "pg", schema }),
    // better-auth skips its origin checks when it detects a test run
    advanced: { ...base.advanced, disableOriginCheck: false },
  });
};

beforeAll(async () => {
  test_db.current = await create_test_db();
  auth = make_auth(test_db.current.db);
});

beforeEach(async () => {
  reset_rate_limits();
  const db = test_db.current!.db;
  await db.delete(session);
  await db.delete(account);
  await db.delete(user_table);

  await seed_password_user(auth, {
    email: VICTIM,
    password: RIGHT_PW,
    name: "Vic",
    first_name: "Vic",
    last_name: "Tim",
  });
  await db
    .update(user_table)
    .set({ emailVerified: true })
    .where(eq(user_table.email, VICTIM));
});

/** through the server-side seam `/login` calls after Turnstile passes */
const attempt = async (
  email: string,
  password: string,
  ip = "203.0.113.7"
): Promise<{ status: number; message?: string }> => {
  try {
    const res = await auth.api.signInEmail({
      body: { email, password },
      headers: new Headers({ "x-forwarded-for": ip }),
      asResponse: true,
    });
    return { status: res.status };
  } catch (err) {
    if (is_sign_in_throttled(err)) {
      return { status: 429, message: err.message };
    }
    throw err;
  }
};

describe("password sign-in throttle", () => {
  it("refuses direct HTTP POSTs to /api/auth/sign-in/email with 404 and spends no /login quota", async () => {
    for (let i = 0; i < 6; i++) {
      const res = await auth.handler(
        new Request(`${BASE_URL}/api/auth/sign-in/email`, {
          method: "POST",
          body: JSON.stringify({
            email: VICTIM,
            password: i === 5 ? RIGHT_PW : "wrong-guess",
          }),
          headers: {
            "content-type": "application/json",
            origin: BASE_URL,
            "x-forwarded-for": "203.0.113.7",
          },
        })
      );
      expect(res.status).toBe(404);
    }

    expect(await test_db.current!.db.select().from(session)).toHaveLength(0);
    expect((await attempt(VICTIM, RIGHT_PW)).status).toBe(200);
  });

  it("refuses sign-in after five wrong passwords, case-insensitively", async () => {
    for (let i = 0; i < 5; i++) {
      expect((await attempt(VICTIM, "wrong-guess")).status).toBe(401);
    }

    const sixth = await attempt(VICTIM, RIGHT_PW);
    expect(sixth.status).toBe(429);
    expect(sixth.message).toBe(THROTTLED);

    const mixed = await attempt("Victim@Example.com", RIGHT_PW, "198.51.100.9");
    expect(mixed.status).toBe(429);
    expect(mixed.message).toBe(THROTTLED);
  });

  it("refuses the 21st attempt from one ip, across addresses, without throttling other auth routes", async () => {
    for (let i = 0; i < 20; i++) {
      expect((await attempt(`user${i}@example.com`, "guess")).status).toBe(401);
    }

    expect((await attempt(VICTIM, RIGHT_PW)).status).toBe(429);
    expect(
      await auth.api.getSession({
        headers: new Headers({ "x-forwarded-for": "203.0.113.7" }),
      })
    ).toBeNull();
    expect((await attempt(VICTIM, RIGHT_PW, "198.51.100.9")).status).toBe(200);
  });

  it("spends no address's quota on attempts its ip was refused", async () => {
    for (let i = 0; i < 20; i++) await attempt(`user${i}@example.com`, "guess");
    for (let i = 0; i < 5; i++) {
      expect((await attempt(VICTIM, "guess")).status).toBe(429);
    }

    const elsewhere = "198.51.100.9";
    for (let i = 0; i < 5; i++) {
      expect((await attempt(VICTIM, "guess", elsewhere)).status).toBe(401);
    }
    expect((await attempt(VICTIM, RIGHT_PW, elsewhere)).status).toBe(429);
  });

  it("lets only five of a parallel burst of wrong passwords reach the password check", async () => {
    const burst = Array.from({ length: 12 }, (_, i) =>
      attempt(VICTIM, "wrong-guess", `198.51.100.${i + 1}`)
    );

    const statuses = (await Promise.all(burst)).map((r) => r.status);

    expect(statuses.filter((s) => s === 401)).toHaveLength(5);
    expect(statuses.filter((s) => s === 429)).toHaveLength(7);
  });

  it("does not count a successful sign-in against the email", async () => {
    for (let i = 0; i < 6; i++) {
      expect((await attempt(VICTIM, RIGHT_PW)).status).toBe(200);
    }
  });

  it("does not count a right password on an unverified address against the email", async () => {
    const unverified = "new@example.com";
    await seed_password_user(auth, {
      email: unverified,
      password: RIGHT_PW,
      name: "New",
      first_name: "New",
      last_name: "Comer",
    });

    for (let i = 0; i < 6; i++) {
      expect((await attempt(unverified, RIGHT_PW)).status).toBe(403);
    }
  });

  it("is_sign_in_throttled ignores non-throttle APIErrors and plain errors", () => {
    expect(
      is_sign_in_throttled(
        new APIError("UNAUTHORIZED", {
          code: "INVALID_EMAIL_OR_PASSWORD",
          message: "Invalid credentials",
        })
      )
    ).toBe(false);
    expect(is_sign_in_throttled(new Error("boom"))).toBe(false);
  });
});
