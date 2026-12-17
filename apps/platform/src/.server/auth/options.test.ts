import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { TestDb } from "$/pg/test-utils/pglite";

// --- hoisted refs ---

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const test_auth_ref = vi.hoisted(() => ({ current: null as any }));
/** every sign-in link the config mails */
const sent_links = vi.hoisted(() => [] as { email: string; url: string }[]);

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

vi.mock("$/email", () => ({
  send_email: vi.fn(),
  sender: "test <test@test.com>",
}));

// --- imports (after mocks) ---

import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { betterAuth } from "better-auth/minimal";
import { eq } from "drizzle-orm";
import { seed_password_user } from "#/__tests__/fixtures/password-user";
import { referral_id } from "#/helpers/referral";
import * as schema from "$/pg/schema";
import {
  account,
  session,
  user as user_table,
  verification,
} from "$/pg/schema/auth";
import { create_test_db } from "$/pg/test-utils/pglite";
import { auth_options, login_link_plugin } from "./options";
import { reset_rate_limits } from "./rate-limit";

const BASE_URL = "http://localhost:4200";
const TEST_SECRET = "test-secret-at-least-32-characters-long!!";
const TEST_EMAIL = "jane@example.com";
const TEST_PW = "Test1234!@";

beforeAll(async () => {
  test_db.current = await create_test_db();

  const deps = {
    send_login_link: async (a: { email: string; url: string }) => {
      sent_links.push(a);
    },
    referral_id,
  };

  test_auth_ref.current = betterAuth({
    ...auth_options(deps),
    plugins: [login_link_plugin(deps)],
    secret: TEST_SECRET,
    baseURL: BASE_URL,
    basePath: "/api/auth",
    database: drizzleAdapter(test_db.current.db, { provider: "pg", schema }),
  });
});

beforeEach(async () => {
  reset_rate_limits();
  sent_links.length = 0;
  const db = test_db.current!.db;
  await db.delete(verification);
  await db.delete(session);
  await db.delete(account);
  await db.delete(user_table);
});

/** a real signed-in session, as a `Cookie` header carries it. the seeded row
 * starts unverified, and only a verified row can sign in. */
async function sign_in(email = TEST_EMAIL) {
  await seed_password_user(test_auth_ref.current, {
    email,
    password: TEST_PW,
    name: email,
    first_name: "Jane",
    last_name: "Doe",
  });
  await test_db
    .current!.db.update(user_table)
    .set({ emailVerified: true })
    .where(eq(user_table.email, email));

  const { headers } = await test_auth_ref.current.api.signInEmail({
    body: { email, password: TEST_PW },
    returnHeaders: true,
  });
  const cookie = headers
    .getSetCookie()
    .map((c: string) => c.split(";")[0])
    .join("; ");
  const h = new Headers();
  h.set("cookie", cookie);
  return h;
}

const row = async (email = TEST_EMAIL) =>
  (
    await test_db
      .current!.db.select()
      .from(user_table)
      .where(eq(user_table.email, email))
  )[0]!;

describe("server-owned user fields", () => {
  it("refuses a client-supplied w_form on /update-user", async () => {
    const headers = await sign_in();

    await expect(
      test_auth_ref.current.api.updateUser({
        body: { w_form: "someone-elses-eid" },
        headers,
      })
    ).rejects.toThrow();

    expect((await row()).w_form).toBeNull();
  });

  it("refuses a client-supplied pay_id on /update-user", async () => {
    const headers = await sign_in();

    await expect(
      test_auth_ref.current.api.updateUser({
        body: { pay_id: "4242" },
        headers,
      })
    ).rejects.toThrow();

    expect((await row()).pay_id).toBeNull();
  });

  it("refuses a client-supplied pay_min on /update-user", async () => {
    const headers = await sign_in();

    await expect(
      test_auth_ref.current.api.updateUser({
        body: { pay_min: 1 },
        headers,
      })
    ).rejects.toThrow();

    expect((await row()).pay_min).toBe(0);
  });

  it("refuses a client-supplied referral_code on /update-user", async () => {
    const headers = await sign_in();
    const minted = (await row()).referral_code;

    await expect(
      test_auth_ref.current.api.updateUser({
        body: { referral_code: "SOMEONE-ELSES" },
        headers,
      })
    ).rejects.toThrow();

    expect((await row()).referral_code).toBe(minted);
  });

  it("refuses a client-supplied signup_date on /update-user", async () => {
    const headers = await sign_in();
    const stamped = (await row()).signup_date;

    await expect(
      test_auth_ref.current.api.updateUser({
        body: { signup_date: "1999-01-01" },
        headers,
      })
    ).rejects.toThrow();

    expect((await row()).signup_date).toEqual(stamped);
  });

  it("still takes a user-editable field on the same endpoint", async () => {
    const headers = await sign_in();

    await test_auth_ref.current.api.updateUser({
      body: { first_name: "Janet" },
      headers,
    });

    expect((await row()).first_name).toBe("Janet");
  });
});

describe("POST /api/auth/sign-in/magic-link", () => {
  it("is refused over http, while the server-side seam still mails a link that redeems", async () => {
    await test_db.current!.db.insert(user_table).values({
      id: crypto.randomUUID(),
      email: TEST_EMAIL,
      name: "Jane Doe",
      first_name: "Jane",
      last_name: "Doe",
      emailVerified: true,
    });

    const res: Response = await test_auth_ref.current.handler(
      new Request(`${BASE_URL}/api/auth/sign-in/magic-link`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE_URL },
        body: JSON.stringify({ email: TEST_EMAIL }),
      })
    );
    expect(res.status).toBe(404);
    expect(sent_links).toHaveLength(0);

    await test_auth_ref.current.api.signInMagicLink({
      body: { email: TEST_EMAIL, callbackURL: "/marketplace" },
      headers: new Headers(),
    });
    expect(sent_links).toHaveLength(1);

    const verified: Response = await test_auth_ref.current.handler(
      new Request(sent_links[0]!.url)
    );
    expect(verified.status).toBe(302);
    expect(verified.headers.get("location")).toBe(`${BASE_URL}/marketplace`);
    expect(verified.headers.getSetCookie().join()).toMatch(/session_token=/);
  });
});

describe("POST /api/auth/sign-in/email", () => {
  it("is refused over http so password checks cannot skip /login Turnstile, while server-side auth.api.signInEmail still signs in", async () => {
    await seed_password_user(test_auth_ref.current, {
      email: TEST_EMAIL,
      password: TEST_PW,
      name: "Jane Doe",
      first_name: "Jane",
      last_name: "Doe",
    });
    await test_db
      .current!.db.update(user_table)
      .set({ emailVerified: true })
      .where(eq(user_table.email, TEST_EMAIL));

    const res: Response = await test_auth_ref.current.handler(
      new Request(`${BASE_URL}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE_URL },
        body: JSON.stringify({ email: TEST_EMAIL, password: TEST_PW }),
      })
    );
    expect(res.status).toBe(404);
    expect(res.headers.getSetCookie()).toHaveLength(0);
    expect(await test_db.current!.db.select().from(session)).toHaveLength(0);

    const server_res: Response = await test_auth_ref.current.api.signInEmail({
      body: { email: TEST_EMAIL, password: TEST_PW },
      headers: new Headers(),
      asResponse: true,
    });
    expect(server_res.status).toBe(200);
    expect(server_res.headers.getSetCookie().join()).toMatch(/session_token=/);
  });
});

describe("POST /api/auth/sign-up/email", () => {
  it("is refused, so every row still comes through the app's own signup", async () => {
    const res: Response = await test_auth_ref.current.handler(
      new Request(`${BASE_URL}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE_URL },
        body: JSON.stringify({
          email: "new@example.com",
          password: TEST_PW,
          name: "new",
          first_name: "Jane",
          last_name: "Doe",
        }),
      })
    );

    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("EMAIL_PASSWORD_SIGN_UP_DISABLED");
    expect(await test_db.current!.db.select().from(user_table)).toHaveLength(0);
  });
});

describe("auth_options rateLimit", () => {
  const deps = { send_login_link: async () => {}, referral_id };

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("enables rateLimit unless AUTH_RATE_LIMIT is off, independent of NODE_ENV", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("AUTH_RATE_LIMIT", "");
    expect(auth_options(deps).rateLimit.enabled).toBe(true);

    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AUTH_RATE_LIMIT", "off");
    expect(auth_options(deps).rateLimit.enabled).toBe(false);

    expect(
      auth_options({ ...deps, auth_rate_limit: true }).rateLimit.enabled
    ).toBe(true);
    expect(
      auth_options({ ...deps, auth_rate_limit: false }).rateLimit.enabled
    ).toBe(false);
  });
});
