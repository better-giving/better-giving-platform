import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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

import { seed_npo } from "#/__tests__/fixtures/funds";
import { doc_args } from "#/__tests__/fixtures/route-args";
import { stored_client } from "$/hosting/platform-client";
import { put_members } from "$/partner/members";
import { hosted_sites } from "$/pg/schema/hosted-sites";
import { npos } from "$/pg/schema/npo";
import { partner_members } from "$/pg/schema/partner";
import { create_test_db } from "$/pg/test-utils/pglite";
import { action as slug_action } from "./_app.login_.site/route";
import { loader as start } from "./auth.site.$label";
import { loader as callback } from "./auth.site.callback";

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

beforeEach(async () => {
  vi.unstubAllGlobals();
  const db = test_db.current!.db;
  await db.delete(partner_members);
  await db.delete(hosted_sites);
  await db.delete(npos);
  const npo = await seed_npo(db, {
    slug: "lantern",
    registration_number: "EIN-R",
  });
  await db.insert(hosted_sites).values({
    npo_id: npo.id,
    label: "lantern-street",
    state: "live",
    ...stored_client({ client_id: "bgp_x", client_secret: "bgcs_y" }),
  });
  await put_members(db as never, npo.id, 1, [
    { email: "a@l.test", money: true },
  ]);
});

const call = (fn: any, url: string, init?: RequestInit) =>
  fn({
    ...doc_args(new Request(url, init)),
    params: { label: "lantern-street" },
  });

describe("the site sign-in routes", () => {
  it("the site-address step sends a live site's address on and says so for none", async () => {
    const body = (site: string) => {
      const f = new FormData();
      f.set("site", site);
      return call(slug_action, "https://app.test/login/site", {
        method: "POST",
        body: f,
      });
    };
    for (const typed of [
      "lantern-street",
      " Lantern-Street.better.giving ",
      "https://lantern-street.better.giving/",
    ]) {
      const res = (await body(typed)) as Response;
      expect(res.headers.get("location")).toBe("/auth/site/lantern-street");
    }
    for (const typed of [
      "lantern-stret",
      "",
      "a b",
      "../x",
      "lantern-street.evil.example",
    ]) {
      const res: any = await body(typed);
      expect(res.error).toBe(
        "No hosted site has that address. Check it and try again."
      );
      expect(res.site).toBe(typed);
    }
  });

  it("the way in sends the person to the site, and an unknown address back to sign in", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({
        issuer: "https://lantern-street.better.giving",
        authorization_endpoint:
          "https://lantern-street.better.giving/authorize",
        token_endpoint: "https://lantern-street.better.giving/token",
        jwks_uri: "https://lantern-street.better.giving/jwks",
      })
    );
    const res = (await call(
      start,
      "https://app.test/auth/site/lantern-street?next=/admin/1/dashboard"
    )) as Response;
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toMatch(
      /^https:\/\/lantern-street\.better\.giving\/authorize\?/
    );
    expect(res.headers.get("set-cookie")).toContain("bg_site_flow=");

    const none = (await start({
      ...doc_args(new Request("https://app.test/auth/site/nope-site")),
      params: { label: "nope-site" },
    } as never)) as Response;
    expect(none.headers.get("location")).toBe(
      "https://app.test/login?site_error=no_site"
    );
  });

  it("a callback with no flow goes back to sign in with what to say, and clears the flow cookie", async () => {
    const res = (await call(
      callback,
      "https://app.test/auth/site/callback?code=c&state=s"
    )) as Response;
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(
      "https://app.test/login?site_error=failed"
    );
    expect(res.headers.get("set-cookie")).toContain("bg_site_flow=;");
  });
});
