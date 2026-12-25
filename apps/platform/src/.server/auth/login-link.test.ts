import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const test_auth_ref = vi.hoisted(() => ({ current: null as any }));
/** every login link the config mails */
const sent_links = vi.hoisted(() => [] as { email: string; url: string }[]);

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

vi.mock("./auth", () => ({
  auth: new Proxy(
    {},
    {
      get(_, prop) {
        if (!test_auth_ref.current) throw new Error("test auth not init");
        return (test_auth_ref.current as any)[prop];
      },
    }
  ),
}));

vi.mock("@/errors/report", () => ({ report_error: vi.fn() }));

import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { betterAuth } from "better-auth/minimal";
import { while_token_writes_fail } from "#/__tests__/fixtures/token-writes";
import { referral_id } from "#/helpers/referral";
import { reset_rate_limits } from "$/auth/rate-limit";
import * as schema from "$/pg/schema";
import { user as user_table } from "$/pg/schema/auth";
import { create_test_db } from "$/pg/test-utils/pglite";
import {
  check_email_url,
  LINK_PER_EMAIL,
  LINK_PER_IP,
  request_login_link,
} from "./login-link";
import { auth_options, login_link_plugin } from "./options";
import { mint_resume_link } from "./resume-link";
import { create_unverified_user } from "./unverified-user";

const ORIGIN = "http://localhost:4200";

beforeAll(async () => {
  test_db.current = await create_test_db();
  const deps = {
    referral_id,
    send_login_link: async (a: { email: string; url: string }) => {
      sent_links.push(a);
    },
  };
  const base = auth_options(deps);
  test_auth_ref.current = betterAuth({
    ...base,
    secret: "test-secret-at-least-32-characters-long!!",
    baseURL: ORIGIN,
    basePath: "/api/auth",
    database: drizzleAdapter(test_db.current.db, { provider: "pg", schema }),
    plugins: [login_link_plugin(deps)],
    // better-auth skips its origin checks when it detects a test run
    advanced: { ...base.advanced, disableOriginCheck: false },
  });
});

beforeEach(async () => {
  reset_rate_limits();
  sent_links.length = 0;
  // opening a link proves its address for as long as the row lives
  await test_db.current!.db.delete(user_table);
});

const from_ip = (ip: string) => new Headers({ "x-forwarded-for": ip });

describe("request_login_link", () => {
  it("stops mailing one address once its quota is spent, whatever its spelling", async () => {
    for (let i = 0; i < LINK_PER_EMAIL.max; i++) {
      await request_login_link({
        email: "victim@example.com",
        headers: from_ip("203.0.113.7"),
      });
    }
    expect(sent_links).toHaveLength(LINK_PER_EMAIL.max);

    await request_login_link({
      email: " Victim@Example.com ",
      headers: from_ip("198.51.100.4"),
    });
    expect(sent_links).toHaveLength(LINK_PER_EMAIL.max);
  });

  it("never charges an address for a source already over its cap", async () => {
    const victim = "victim@example.com";
    for (let i = 0; i < LINK_PER_IP.max; i++) {
      await request_login_link({
        email: `donor${i}@example.com`,
        headers: from_ip("203.0.113.9"),
      });
    }
    for (let i = 0; i < LINK_PER_EMAIL.max; i++) {
      await request_login_link({
        email: victim,
        headers: from_ip("203.0.113.9"),
      });
    }
    expect(sent_links).toHaveLength(LINK_PER_IP.max);

    // the victim's own quota is whole
    sent_links.length = 0;
    for (let i = 0; i < LINK_PER_EMAIL.max; i++) {
      await request_login_link({
        email: victim,
        headers: from_ip("198.51.100.4"),
      });
    }
    expect(sent_links).toHaveLength(LINK_PER_EMAIL.max);
  });

  it("hands the source back a request the address refused", async () => {
    // spends the address, then asks past it until the source's cap is covered
    for (let i = 0; i < LINK_PER_IP.max; i++) {
      await request_login_link({
        email: "victim@example.com",
        headers: from_ip("203.0.113.9"),
      });
    }
    expect(sent_links).toHaveLength(LINK_PER_EMAIL.max);

    for (let i = 0; i < LINK_PER_IP.max - LINK_PER_EMAIL.max; i++) {
      await request_login_link({
        email: `donor${i}@example.com`,
        headers: from_ip("203.0.113.9"),
      });
    }
    expect(sent_links).toHaveLength(LINK_PER_IP.max);
  });

  it("hands an address back a send the adapter failed, but the source still pays", async () => {
    await while_token_writes_fail(test_db.current!, async () => {
      for (let i = 0; i < LINK_PER_IP.max; i++) {
        await request_login_link({
          email: "victim@example.com",
          headers: from_ip("203.0.113.9"),
        });
      }
    });
    expect(sent_links).toHaveLength(0);

    // a failed send still cost the source
    await request_login_link({
      email: "donor@example.com",
      headers: from_ip("203.0.113.9"),
    });
    expect(sent_links).toHaveLength(0);

    await request_login_link({
      email: "victim@example.com",
      headers: from_ip("198.51.100.4"),
    });
    expect(sent_links).toHaveLength(1);
  });
});

/** opens a mailed link as a browser would, and says where it lands */
async function open_link(url: string) {
  const res: Response = await test_auth_ref.current.handler(new Request(url));
  return {
    status: res.status,
    location: res.headers.get("location"),
    signed_in: res.headers
      .getSetCookie()
      .some((c) => c.startsWith("better-auth.session_token=")),
  };
}

const PAGES = [
  ["no query", "/marketplace"],
  ["a referral code", "/register/welcome?referrer=ABC123"],
  [
    "an assistant's request",
    "/admin/connector/allow?client=https%3A%2F%2Fclaude.ai%2Fcb%3Fa%3D1%26b%3D2&state=a~b%2Bc%3D",
  ],
  ["a percent sign", "/marketplace?query=100%25"],
] as const;

describe("opening the mailed link", () => {
  it.each(["https://evil.example/phish", "//evil.example", "/%2Fevil.example"])(
    "lands an off-site redirect_to (%s) on the marketplace, used or not",
    async (off_site) => {
      const email = "lead@example.org";
      await create_unverified_user({ email });
      await request_login_link({ email, redirect_to: off_site });
      const [link] = sent_links;

      expect((await open_link(link!.url)).location).toBe(
        `${ORIGIN}/marketplace`
      );
      const used = new URL((await open_link(link!.url)).location!);
      expect(used.origin).toBe(ORIGIN);
      expect(used.searchParams.get("redirect")).toBe("/marketplace");
    }
  );

  it.each(PAGES)("signs them in on a page with %s", async (_, page) => {
    const email = "lead@example.org";
    await create_unverified_user({ email });
    await request_login_link({ email, redirect_to: page });

    expect(await open_link(sent_links[0]!.url)).toEqual({
      status: 302,
      location: `${ORIGIN}${page}`,
      signed_in: true,
    });
  });

  it.each(PAGES)(
    "opens check-email on a used link, whose resend lands on a page with %s",
    async (_, page) => {
      const email = "lead+giving@example.org";
      await create_unverified_user({ email });
      await request_login_link({ email, redirect_to: page });
      await open_link(sent_links[0]!.url);

      const used = await open_link(sent_links[0]!.url);
      expect(used).toMatchObject({ status: 302, signed_in: false });
      const screen = new URL(used.location!);
      expect(screen.origin + screen.pathname).toBe(`${ORIGIN}/check-email`);
      expect(Object.fromEntries(screen.searchParams)).toMatchObject({
        email,
        redirect: page,
        stale: "1",
      });

      await request_login_link({
        email: screen.searchParams.get("email")!,
        redirect_to: screen.searchParams.get("redirect")!,
      });
      expect(await open_link(sent_links[1]!.url)).toEqual({
        status: 302,
        location: `${ORIGIN}${page}`,
        signed_in: true,
      });
    }
  );

  it("refuses a mailed link whose callbackURL was swapped for an off-site page", async () => {
    const email = "lead@example.org";
    await create_unverified_user({ email });
    await request_login_link({ email });
    const link = new URL(sent_links[0]!.url);
    // verify decodes the value once more after the query string is parsed
    link.searchParams.set(
      "callbackURL",
      encodeURIComponent("https://evil.example/phish")
    );

    expect(await open_link(link.href)).toEqual({
      status: 403,
      location: null,
      signed_in: false,
    });
  });

  it("resumes an application, and opens check-email for the same address once used", async () => {
    const email = "resume+giving@example.org";
    // the escaped `%` is lost by a target sent without its extra encoding
    const page = "/register/r1/4?note=100%25";
    await create_unverified_user({ email });
    const url = await mint_resume_link({ email, redirect_to: page });

    expect(await open_link(url)).toEqual({
      status: 302,
      location: `${ORIGIN}${page}`,
      signed_in: true,
    });

    const screen = new URL((await open_link(url)).location!);
    expect(screen.pathname).toBe("/check-email");
    expect(Object.fromEntries(screen.searchParams)).toMatchObject({
      email,
      redirect: page,
      stale: "1",
    });
  });
});

describe("check_email_url", () => {
  it("keeps an on-site redirect and drops an off-site one", () => {
    const on_site = check_email_url({
      email: "d@x.org",
      redirect_to: "/donate/1",
    });
    expect(new URL(on_site, ORIGIN).searchParams.get("redirect")).toBe(
      "/donate/1"
    );

    const off_site = check_email_url({
      email: "d@x.org",
      redirect_to: "//evil.example",
    });
    expect(new URL(off_site, ORIGIN).searchParams.has("redirect")).toBe(false);
  });
});
