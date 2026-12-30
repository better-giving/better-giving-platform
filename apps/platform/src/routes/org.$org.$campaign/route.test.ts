import { eq } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { to_from } from "@/donations/helpers";
import { donor_fv_init, type IDonationIntent } from "@/donations/schema";
import { doc_args } from "$/__tests__/fixtures/route-args";
import { user } from "$/pg/schema/auth";
import { npos } from "$/pg/schema/npo";
import { registrations } from "$/pg/schema/registration";
import { user_npo_memberships } from "$/pg/schema/user";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const get_session = vi.hoisted(() =>
  vi.fn(async (_: Request) => ({ user: undefined as any }))
);

const stripe_intent = vi.hoisted(() => vi.fn());
vi.mock("$/donation-intents/stripe", () => ({ stripe_intent }));
const crypto_intent = vi.hoisted(() => vi.fn());
vi.mock("$/donation-intents/crypto", () => ({ crypto_intent }));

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
  get_session,
}));

const { campaign_members, campaigns, supporter_campaigns } =
  await import("$/pg/schema/campaign");
const { dists } = await import("$/pg/schema/dist");
const { donation_donors, donations } = await import("$/pg/schema/donation");
const { donation_messages } = await import("$/pg/schema/donation-message");
const { create_test_db } = await import("$/pg/test-utils/pglite");
const { campaign_return_cookie, campaign_thanks_cookie, donations_cookie } =
  await import("#/.server/cookie");
const { npo_donors } = await import("#/.server/npo-donors");
const { headers, loader } = await import("./api");
const { shown_totals } = await import("./format");
const { meta } = await import("./route");
const { base_url } = await import("@/constants/env");

const USER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  const db = test_db.current!.db;
  get_session.mockReset();
  get_session.mockResolvedValue({ user: undefined as any });
  await db.delete(dists);
  await db.delete(donation_messages);
  await db.delete(donation_donors);
  await db.delete(donations);
  await db.delete(supporter_campaigns);
  await db.delete(campaign_members);
  await db.delete(campaigns);
  await db.delete(registrations);
  await db.delete(user_npo_memberships);
  await db.delete(npos);
  await db.delete(user);
  await db.insert(user).values({
    id: USER,
    name: "Ada Admin",
    email: "ada-public@test.com",
    emailVerified: false,
    createdAt: new Date(),
    updatedAt: new Date(),
    first_name: "Ada",
    last_name: "Admin",
  });
});

async function org(active = true, url: string | null = null) {
  const [row] = await test_db
    .current!.db.insert(npos)
    .values({
      registration_number: "EIN-PUBLIC",
      name: "Acme",
      slug: "acme",
      endow_designation: "Charity",
      overview_pt: "[]",
      hq_country: "United States",
      active,
      published: true,
      url,
    })
    .returning();
  return row!;
}

async function campaign(
  npo_id: number,
  o: {
    id?: string;
    slug?: string;
    status?: "draft" | "live" | "ended";
    ends_at?: string | null;
    campaign_type?: "monthly";
    donate_methods?: null;
    donate_frequencies?: ("one-time" | "monthly")[] | null;
  } = {}
) {
  const id = o.id ?? "camp-public";
  await test_db.current!.db.insert(campaigns).values({
    id,
    owner_npo_id: npo_id,
    creator_id: USER,
    name: "Winter drive",
    slug: o.slug ?? "winter",
    status: o.status ?? "live",
    ends_at: o.ends_at ?? null,
    description_pt: "[]",
    campaign_type: o.campaign_type,
    donate_methods: o.donate_methods === undefined ? ["stripe"] : null,
    donate_frequencies:
      o.donate_frequencies === undefined
        ? ["one-time", "monthly"]
        : o.donate_frequencies,
    published_at: "2026-01-01T00:00:00.000Z",
  });
  await test_db.current!.db.insert(campaign_members).values({
    campaign_id: id,
    npo_id,
  });
}

async function gift(o: {
  id: string;
  email: string;
  status: string;
  name: string;
  via?: string;
  amount_base?: number;
  campaign_id?: string;
  with_donor?: boolean;
}) {
  const db = test_db.current!.db;
  await db.insert(donations).values({
    id: o.id,
    upusd: 40,
    status: o.status,
    amount_base: o.amount_base ?? 40,
    amount_tip: 0,
    amount_fee_allowance: 0,
    currency: "USD",
    frequency: "one-time",
    source: "bg-marketplace",
    via: o.via ?? "stripe",
    campaign_id: o.campaign_id ?? "camp-public",
  });
  if (o.with_donor !== false) {
    await db.insert(donation_donors).values({
      donation_id: o.id,
      email: o.email,
      name: o.name,
    });
  }
  await db.insert(donation_messages).values({
    id: `msg-${o.id}`,
    donation_id: o.id,
    donor_name: o.name,
  });
}

function email_keys(value: unknown): string[] {
  if (value == null || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(email_keys);
  return Object.entries(value).flatMap(([key, child]) =>
    key === "email" ? [key] : email_keys(child)
  );
}

/** the loader's answer as it leaves the route: its data plus response init */
function respond(url: string, cookie?: string) {
  const u = new URL(url);
  const req = new Request(url, cookie ? { headers: { cookie } } : undefined);
  return loader({
    ...doc_args(req),
    params: {
      org: u.pathname.split("/")[2],
      campaign: u.pathname.split("/")[3],
    },
  } as any);
}

const load = (url: string, cookie?: string) =>
  respond(url, cookie).then((r) => r.data);

const cookie_pair = (set_cookie: string) => set_cookie.split(";")[0]!;

async function donations_cookie_for(
  entries: Record<string, number>
): Promise<string> {
  return cookie_pair(await donations_cookie.serialize(entries));
}

async function owned_cookie(...ids: string[]): Promise<string> {
  const base = Date.now() + 60_000;
  const entries: Record<string, number> = {};
  ids.forEach((id, i) => {
    entries[id] = base + i * 1_000;
  });
  return donations_cookie_for(entries);
}

async function checkout(
  npo_id: number,
  campaign_id: string,
  payment: Pick<IDonationIntent, "via" | "amount" | "currency">,
  cookie = ""
) {
  const { action } = await import("#/routes/api.donation-intents/route");
  const { RouterContextProvider } = await import("react-router");
  const req = new Request("https://x/api/donation-intents", {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({
      ...payment,
      via_extra: "",
      to_id: String(npo_id),
      campaign_id,
      donor: { email: "ada@test.com" },
      source: "bg-marketplace",
      frequency: "one-time",
    }),
  });
  const res = (await action({
    ...doc_args(req),
    params: {},
    context: new RouterContextProvider(),
    pattern: "/api/donation-intents",
  })) as Response;
  expect(res.status).toBe(200);
  const { campaign_return } = (await res.json()) as {
    campaign_return: string;
  };
  return {
    marker: campaign_return,
    cookie: apply_cookies(cookie, res.headers),
  };
}

async function checkout_ticket(
  donation_id: string,
  campaign_id = "camp-public"
) {
  const marker = crypto.randomUUID();
  const cookie = cookie_pair(
    await campaign_return_cookie(marker).serialize({
      marker,
      campaign_id,
      donation_id,
    })
  );
  return { marker, cookie, url: `https://x/org/acme/winter?thanks=${marker}` };
}

async function return_for(id: string) {
  const ticket = await checkout_ticket(id);
  return follow_return(
    ticket.url,
    [ticket.cookie, await owned_cookie(id)].join("; ")
  );
}

function apply_cookies(cookie: string, headers: Headers) {
  const jar = new Map<string, string>();
  for (const field of [...cookie.split("; "), ...headers.getSetCookie()]) {
    const pair = cookie_pair(field);
    const name = pair.split("=")[0];
    if (!name) continue;
    if (field.includes("Max-Age=0")) jar.delete(name);
    else jar.set(name, pair);
  }
  return [...jar.values()].join("; ");
}

async function return_redirect(url: string, cookie?: string) {
  const bounced = await respond(url, cookie).catch((e: unknown) => e);
  expect(bounced).toBeInstanceOf(Response);
  const redirect = bounced as Response;
  expect(redirect.status).toBe(303);
  expect(redirect.headers.get("cache-control")).toBe("private, no-store");
  expect(redirect.headers.get("referrer-policy")).toBe("no-referrer");
  const location = redirect.headers.get("location");
  expect(location).toBeTruthy();

  return { redirect, location: location! };
}

/** exercises the full 303 bounce + clean campaign load */
async function follow_return(url: string, cookie?: string) {
  const { redirect, location } = await return_redirect(url, cookie);
  const next_cookies = apply_cookies(cookie ?? "", redirect.headers);
  const target = new URL(location, url).toString();
  const res = await respond(target, next_cookies || undefined);
  return {
    redirect,
    location,
    url: target,
    res,
    data: res.data,
    cookie: apply_cookies(next_cookies, composed_headers(res)),
  };
}

function expect_notice(location: string, path = "/org/acme/winter") {
  const notice = new URL(location, "https://x").searchParams.get("notice");
  expect(notice).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  );
  expect(location).toBe(
    `${path}${path.includes("?") ? "&" : "?"}notice=${notice}`
  );
  return notice!;
}

/** the document's headers, composed as react-router does. a route whose
 * loader threw records no loaderData, so its `loaderHeaders` is empty and the
 * thrown response's headers arrive only as `errorHeaders`; a successful load
 * carries its `data()` init headers as `loaderHeaders`. */
function composed_headers(outcome: unknown) {
  const threw = outcome instanceof Response;
  const own = new Headers(
    threw
      ? outcome.headers
      : (outcome as Awaited<ReturnType<typeof respond>>).init?.headers
  );
  return new Headers(
    headers({
      loaderHeaders: threw ? new Headers() : own,
      parentHeaders: new Headers(),
      actionHeaders: new Headers(),
      errorHeaders: threw ? own : undefined,
    })
  );
}

const cache_control = (outcome: unknown) =>
  composed_headers(outcome).get("cache-control");

async function status_of(p: Promise<unknown>) {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(Response);
    return (err as Response).status;
  }
  expect.fail("expected a thrown response");
}

describe("public campaign page", () => {
  it("404s a draft and an unknown slug", async () => {
    const npo = await org();
    await campaign(npo.id, { status: "draft" });
    expect(await status_of(load("https://x/org/acme/winter"))).toBe(404);
    expect(await status_of(load("https://x/org/acme/missing"))).toBe(404);
  });

  it("301s a published owner's id url to its slug url, keeping the query", async () => {
    const npo = await org();
    await test_db
      .current!.db.update(npos)
      .set({ published: true })
      .where(eq(npos.id, npo.id));
    await campaign(npo.id);

    const res = await load(`https://x/org/${npo.id}/WINTER?amount=50`).catch(
      (e: unknown) => e
    );

    expect(res).toBeInstanceOf(Response);
    expect((res as Response).status).toBe(301);
    expect((res as Response).headers.get("location")).toBe(
      "/org/acme/winter?amount=50"
    );
  });

  describe("casing", () => {
    async function publish(npo_id: number) {
      await test_db
        .current!.db.update(npos)
        .set({ published: true })
        .where(eq(npos.id, npo_id));
    }

    it.each([
      ["https://x/org/Acme/winter?amount=50", "/org/acme/winter?amount=50"],
      ["https://x/org/acme/Winter", "/org/acme/winter"],
      ["https://x/org/ACME/WINTER?a=1&b=2", "/org/acme/winter?a=1&b=2"],
    ])("301s %s to the stored slugs, keeping the query", async (url, to) => {
      const npo = await org();
      await publish(npo.id);
      await campaign(npo.id);

      const res = await load(url).catch((e: unknown) => e);

      expect(res).toBeInstanceOf(Response);
      expect((res as Response).status).toBe(301);
      expect((res as Response).headers.get("location")).toBe(to);
    });

    it("caches a case-only 301 for a minute, so a case-only rename can't loop", async () => {
      const npo = await org();
      await publish(npo.id);
      await campaign(npo.id);

      const res = (await load("https://x/org/Acme/winter").catch(
        (e: unknown) => e
      )) as Response;

      expect(res.headers.get("cache-control")).toBe(
        "public, max-age=60, s-maxage=60"
      );
    });

    it("keeps the long cache on the id alias, which no rename reverses", async () => {
      const npo = await org();
      await publish(npo.id);
      await campaign(npo.id);

      const res = (await load(`https://x/org/${npo.id}/winter`).catch(
        (e: unknown) => e
      )) as Response;

      expect(res.headers.get("cache-control")).toBe(
        "public, max-age=3600, s-maxage=86400"
      );
    });

    it("serves the exact stored slugs, with them as the canonical url", async () => {
      const npo = await org();
      await publish(npo.id);
      await campaign(npo.id);

      const data = await load("https://x/org/acme/winter");

      expect(data.canonical).toBe("https://x/org/acme/winter");
    });

    it("keeps an unpublished owner's slug out of a cached redirect", async () => {
      const npo = await org();
      await test_db
        .current!.db.update(npos)
        .set({ published: false })
        .where(eq(npos.id, npo.id));
      await campaign(npo.id);

      const res = await respond("https://x/org/Acme/winter").catch(
        (e: unknown) => e
      );

      expect(res).toBeInstanceOf(Response);
      expect((res as Response).status).toBe(404);
    });
  });

  async function unpublish(npo_id: number) {
    await test_db
      .current!.db.update(npos)
      .set({ published: false })
      .where(eq(npos.id, npo_id));
  }

  it("404s an unpublished owner's campaign for an anonymous visitor, kept out of shared caches", async () => {
    const npo = await org();
    await unpublish(npo.id);
    await campaign(npo.id);

    for (const param of ["acme", String(npo.id)]) {
      const res = await respond(`https://x/org/${param}/winter`).catch(
        (e: unknown) => e
      );
      expect(res).toBeInstanceOf(Response);
      expect((res as Response).status).toBe(404);
      expect(cache_control(res)).toBe("private, no-store");
    }
  });

  it("404s an unpublished owner's campaign for a signed-in admin of another org", async () => {
    const npo = await org();
    await unpublish(npo.id);
    await campaign(npo.id);
    // USER admins a *different* org, so `npo_admin_member`'s npo_id filter is
    // what refuses this one — a dropped filter would wrongly grant access
    const [other] = await test_db
      .current!.db.insert(npos)
      .values({
        registration_number: "EIN-OTHER",
        name: "Other",
        slug: "other",
        endow_designation: "Charity",
        overview_pt: "[]",
        hq_country: "United States",
        active: true,
        published: true,
      })
      .returning();
    await test_db
      .current!.db.insert(user_npo_memberships)
      .values({ user_id: USER, npo_id: other!.id });
    get_session.mockResolvedValue({ user: { id: USER, role: null } });

    const res = await respond("https://x/org/acme/winter").catch(
      (e: unknown) => e
    );
    expect(res).toBeInstanceOf(Response);
    expect((res as Response).status).toBe(404);
    expect(cache_control(res)).toBe("private, no-store");
  });

  it("serves an unpublished owner's campaign to its own admin at its id url, naming no slug, kept out of shared caches", async () => {
    const npo = await org();
    await unpublish(npo.id);
    await campaign(npo.id);
    await test_db
      .current!.db.insert(user_npo_memberships)
      .values({ user_id: USER, npo_id: npo.id });
    get_session.mockResolvedValue({ user: { id: USER, role: null } });

    const res = await respond(`https://x/org/${npo.id}/winter`);

    expect(res.data.campaign.slug).toBe("winter");
    expect(res.data.npo.id).toBe(npo.id);
    expect(cache_control(res)).toBe("private, no-store");
  });

  it("serves an unpublished owner's campaign to a platform admin, kept out of shared caches", async () => {
    const npo = await org();
    await unpublish(npo.id);
    await campaign(npo.id);
    get_session.mockResolvedValue({ user: { id: USER, role: "admin" } });

    const res = await respond("https://x/org/acme/winter");

    expect(res.data.campaign.slug).toBe("winter");
    expect(res.data.npo.id).toBe(npo.id);
    expect(cache_control(res)).toBe("private, no-store");
  });

  it("serves a published owner's campaign without a private cache header", async () => {
    const npo = await org();
    await campaign(npo.id);

    const res = await respond("https://x/org/acme/winter");

    expect(res.data.campaign.slug).toBe("winter");
    expect(cache_control(res)).toBeNull();
  });

  it("serves a slugless owner's campaign at the owner's id url", async () => {
    const npo = await org();
    await test_db
      .current!.db.update(npos)
      .set({ slug: null })
      .where(eq(npos.id, npo.id));
    await campaign(npo.id);

    const data = await load(`https://x/org/${npo.id}/winter`);

    expect(data.campaign.slug).toBe("winter");
    expect(data.npo.id).toBe(npo.id);
  });

  it("returns a live campaign and ignores an invalid prefill", async () => {
    const npo = await org();
    await campaign(npo.id);
    const data = await load(
      "https://x/org/acme/winter?amount=nope&frequency=yearly"
    );
    expect(data.campaign.slug).toBe("winter");
    expect(data.closed).toBe(false);
    expect(data.prefill_amount_usd).toBeUndefined();
    expect(data.prefill_frequency).toBeUndefined();
    expect(data.donor_count).toBe(0);
  });

  it("defaults a monthly campaign to monthly unless the query asks otherwise", async () => {
    const npo = await org();
    await campaign(npo.id, { campaign_type: "monthly" });
    const monthly = await load("https://x/org/acme/winter");
    expect(monthly.prefill_frequency).toBe("monthly");
    const once = await load("https://x/org/acme/winter?frequency=one-time");
    expect(once.prefill_frequency).toBe("one-time");
    await campaign(npo.id, {
      id: "once-only",
      slug: "once-only",
      campaign_type: "monthly",
      donate_frequencies: ["one-time"],
    });
    const blocked = await load("https://x/org/acme/once-only");
    expect(blocked.prefill_frequency).toBeUndefined();
  });

  it("offers what its nonprofit accepts when the campaign stores no choice", async () => {
    const npo = await org();
    await test_db
      .current!.db.update(npos)
      .set({ donate_methods: ["daf"], donate_frequencies: ["one-time"] });
    await campaign(npo.id, { donate_methods: null, donate_frequencies: null });

    const data = await load("https://x/org/acme/winter?frequency=monthly");

    expect(data.campaign.donate_methods).toEqual(["daf"]);
    expect(data.campaign.donate_frequencies).toEqual(["one-time"]);
    expect(data.prefill_frequency).toBeUndefined();
  });

  it("prefills amount and frequency when both are valid for the campaign", async () => {
    const npo = await org();
    await campaign(npo.id);
    const data = await load(
      "https://x/org/acme/winter?amount=50&frequency=monthly"
    );
    expect(data.prefill_amount_usd).toBe("50");
    expect(data.prefill_frequency).toBe("monthly");
    expect(data.npo.id).toBe(npo.id);
  });

  it("counts distinct settled donors and skips an unfinished or refunded gift", async () => {
    const npo = await org();
    await campaign(npo.id);
    const db = test_db.current!.db;
    async function gift(
      id: string,
      email: string,
      status: string,
      dist_status?: "settled" | "refunded"
    ) {
      await db.insert(donations).values({
        id,
        upusd: 10,
        status,
        amount_base: 10,
        amount_tip: 0,
        amount_fee_allowance: 0,
        currency: "USD",
        frequency: "one-time",
        source: "bg-marketplace",
        via: "stripe",
        campaign_id: "camp-public",
      });
      await db.insert(donation_donors).values({ donation_id: id, email });
      if (dist_status) {
        await db.insert(dists).values({
          id: `${id}-dist`,
          donation_id: id,
          status: dist_status,
          date_created: "2026-02-01T00:00:00.000Z",
          to_id: npo.id,
          amount_denom: "USD",
        });
      }
    }
    await gift("g1", "Ada@test.com", "settled", "settled");
    await gift("g2", "ada@test.com", "settled", "settled");
    await gift("g3", "Bea@test.com", "settled", "settled");
    await gift("g4", "Cara@test.com", "intent");
    // a refund flips the dist, not the donation
    await gift("g5", "Dee@test.com", "settled", "refunded");
    const data = await load("https://x/org/acme/winter");
    // email as stored, like the org's donor count: Ada and ada are two
    expect(data.donor_count).toBe(3);
  });

  it("returns no ein and no website when the nonprofit has no registration", async () => {
    const npo = await org();
    await campaign(npo.id);
    const data = await load("https://x/org/acme/winter");
    expect(data.npo.ein).toBeNull();
    expect(data.npo.url).toBeNull();
    expect(data.thanks_amount).toBeNull();
    expect(data.thanks_name).toBeNull();
  });

  it("returns the approved 501(c)(3) ein and the nonprofit website", async () => {
    const npo = await org(true, "https://acme.example/give");
    await campaign(npo.id);
    await test_db.current!.db.insert(registrations).values({
      id: "approved",
      r_id: "approved@test.com",
      status: "03",
      o_type: "501c3",
      o_ein: "22-2222222",
      status_approved_npo_id: npo.id,
      updated_at: "2026-06-01T00:00:00.000Z",
    });
    const data = await load("https://x/org/acme/winter");
    expect(data.npo.ein).toBe("22-2222222");
    expect(data.npo.url).toBe("https://acme.example/give");
    // the profile's public credential, carried for the page's structured data
    expect(data.npo.registration_number).toBe("EIN-PUBLIC");
    expect(data.npo).not.toHaveProperty("tagline");
  });

  it("redirects to a clean campaign URL and loads the gift identified by the signed cookie", async () => {
    const npo = await org();
    await campaign(npo.id);
    const db = test_db.current!.db;
    await db.insert(donations).values({
      id: "usd-gift",
      upusd: 1,
      status: "intent",
      amount_base: 80,
      amount_tip: 15,
      amount_fee_allowance: 5,
      currency: "USD",
      frequency: "one-time",
      source: "bg-marketplace",
      via: "stripe",
      campaign_id: "camp-public",
    });
    await db.insert(donation_donors).values({
      donation_id: "usd-gift",
      email: "ada@test.com",
      name: "Ada",
    });

    const ticket = await checkout_ticket("usd-gift");
    const { redirect, location, res, data } = await follow_return(
      ticket.url + "&amount=50&ref=mail&notice=stale",
      [ticket.cookie, await owned_cookie("usd-gift")].join("; ")
    );

    const notice = expect_notice(
      location,
      "/org/acme/winter?amount=50&ref=mail"
    );
    expect(notice).not.toBe(ticket.marker);
    const set_cookie = redirect.headers
      .getSetCookie()
      .find((c) => c.startsWith(`bg-campaign-thanks-${notice}=`));
    expect(set_cookie).toContain("Max-Age=900");
    expect(set_cookie).toContain("Path=/org");
    expect(set_cookie).toContain("HttpOnly");
    expect(set_cookie).toContain("Secure");
    expect(set_cookie).toContain("SameSite=Lax");
    expect(cache_control(res)).toBe("private, no-store");
    expect(composed_headers(res).get("referrer-policy")).toBe("no-referrer");
    expect(composed_headers(res).getSetCookie()).toEqual([]);
    expect(data.thanks_amount).toBe("$100");
    expect(data.gift_failed).toBe(false);
    expect(data.thanks_name).toBe("Ada");
    expect(data.thanks_receipt).toBe("/donations/usd-gift");
    expect(data.thanks_usd).toBe(80);
    expect(data.thanks_settled).toBe(false);
    expect(data.donor_count).toBe(0);
    expect(data.campaign.raised).toBe(0);
  });

  it("shows You until PayPal supplies the donor's name", async () => {
    const npo = await org();
    await campaign(npo.id);
    await gift({
      id: "paypal-gift",
      via: "paypal",
      status: "created",
      email: donor_fv_init.email,
      name: to_from(donor_fv_init).from_name!,
    });
    const pending = await return_for("paypal-gift");
    expect(pending.data.thanks_name).toBe("You");
    await test_db
      .current!.db.update(donation_donors)
      .set({ email: "ada@test.com", name: "Ada Reed" })
      .where(eq(donation_donors.donation_id, "paypal-gift"));
    expect((await load(pending.url, pending.cookie)).thanks_name).toBe(
      "Ada Reed"
    );
  });

  it("formats a non-USD gift as the amount plus its currency code", async () => {
    const npo = await org();
    await campaign(npo.id);
    const db = test_db.current!.db;
    await db.insert(donations).values({
      id: "eur-gift",
      upusd: 0.8,
      status: "intent",
      amount_base: 40,
      amount_tip: 0,
      amount_fee_allowance: 0,
      currency: "EUR",
      frequency: "one-time",
      source: "bg-marketplace",
      via: "stripe",
      campaign_id: "camp-public",
    });
    await db.insert(donation_donors).values({
      donation_id: "eur-gift",
      email: "ada@test.com",
      name: "Anonymous",
    });

    const { location, data } = await return_for("eur-gift");

    expect_notice(location);
    expect(data.thanks_amount).toBe("40 EUR");
    expect(data.thanks_name).toBe("You");
    expect(data.thanks_usd).toBe(50);
    expect(data.thanks_settled).toBe(false);
  });

  it("keeps the original BTC pledge when confirmation changes the gift amount", async () => {
    const npo = await org();
    const campaign_id = crypto.randomUUID();
    await campaign(npo.id, { id: campaign_id });
    crypto_intent.mockResolvedValueOnce({
      don_id: "btc-gift",
      body: { order_id: "btc-gift", amount: 0.0112 },
    });
    const ticket = await checkout(npo.id, campaign_id, {
      via: "crypto",
      currency: "BTC",
      amount: { base: 0.01, tip: 0.001, fee_allowance: 0.00011 },
    });
    await test_db.current!.db.insert(donations).values({
      id: "btc-gift",
      campaign_id,
      upusd: 0.00002,
      status: "confirmed",
      amount_base: 0.0101,
      amount_tip: 0.001,
      amount_fee_allowance: 0.0001,
      currency: "BTC",
      frequency: "one-time",
      source: "bg-marketplace",
      via: "crypto:btc",
    });
    const result = await follow_return(
      `https://x/org/acme/winter?thanks=${ticket.marker}&donation_amount=999`,
      ticket.cookie
    );
    expect_notice(result.location);
    expect(result.data.thanks_amount).toBe("0.01 BTC");
    expect(result.data.thanks_receipt).toBe("/donations/btc-gift");
    expect(result.data.thanks_usd).toBeCloseTo(505);
  });

  it("shows the completed checkout even with a newer intent for this campaign", async () => {
    const npo = await org();
    const campaign_id = crypto.randomUUID();
    await campaign(npo.id, { id: campaign_id });
    function card(id: string, base: number, cookie?: string) {
      stripe_intent.mockResolvedValueOnce({
        don_id: id,
        body: { order_id: id },
      });
      return checkout(
        npo.id,
        campaign_id,
        {
          via: "card",
          amount: { base, tip: 0, fee_allowance: 0 },
          currency: "USD",
        },
        cookie
      );
    }
    const { marker: first, cookie: initial } = await card("paid", 25);
    const { marker: second, cookie } = await card("later", 90, initial);
    await gift({
      id: "later",
      campaign_id,
      amount_base: 90,
      email: "ada@test.com",
      name: "Ada",
      status: "intent",
    });
    await gift({
      id: "paid",
      campaign_id,
      amount_base: 25,
      email: "ada@test.com",
      name: "  ",
      status: "settled",
    });
    const result = await follow_return(
      `https://x/org/acme/winter?thanks=${first}`,
      cookie
    );
    expect_notice(result.location);
    expect(result.data.thanks_amount).toBe("$25");
    expect(result.data.thanks_name).toBe("You");
    expect(result.data.thanks_receipt).toBe("/donations/paid");
    expect(result.cookie).not.toContain(`bg-campaign-return-${first}=`);
    expect(result.cookie).toContain(`bg-campaign-return-${second}=`);
  });

  it("keeps each tab's receipt on reload after two completed checkouts in one browser", async () => {
    const npo = await org();
    await campaign(npo.id);
    const donor = { email: "ada@test.com", name: "Ada", status: "settled" };
    await gift({ ...donor, id: "first", amount_base: 25 });
    await gift({ ...donor, id: "second", amount_base: 90 });
    const first = await checkout_ticket("first");
    const second = await checkout_ticket("second");
    const jar = [
      first.cookie,
      second.cookie,
      await owned_cookie("first", "second"),
    ].join("; ");
    const a = await follow_return(first.url, jar);
    const b = await follow_return(second.url, a.cookie);
    expect(await load(a.url, b.cookie)).toMatchObject({
      thanks_amount: "$25",
      thanks_receipt: "/donations/first",
    });
    expect(await load(b.url, b.cookie)).toMatchObject({
      thanks_amount: "$90",
      thanks_receipt: "/donations/second",
    });
    expect(
      (await load("https://x/org/acme/winter", b.cookie)).thanks_receipt
    ).toBeNull();
  });

  it("preserves a notice through a private alias redirect without granting access from the URL", async () => {
    const npo = await org();
    await campaign(npo.id);
    await gift({
      id: "paid",
      email: "ada@test.com",
      status: "settled",
      name: "Ada",
    });
    const paid = await return_for("paid");
    const alias = paid.url.replace("/acme/winter", `/${npo.id}/WINTER`);
    const moved = await respond(alias, paid.cookie).catch((e: unknown) => e);
    expect(moved).toBeInstanceOf(Response);
    const redirect = moved as Response;
    expect(redirect.status).toBe(301);
    expect(redirect.headers.get("location")).toBe(paid.location);
    expect(redirect.headers.get("cache-control")).toBe("private, no-store");
    expect(redirect.headers.get("referrer-policy")).toBe("no-referrer");
    expect((await load(paid.url)).thanks_receipt).toBeNull();
  });

  it("ignores expired entries in the donations cookie and shows no thanks without ownership", async () => {
    const npo = await org();
    await campaign(npo.id);
    await gift({
      id: "expired-gift",
      email: "ada@test.com",
      status: "intent",
      name: "Ada",
    });

    const expired = await donations_cookie_for({
      "expired-gift": Date.now() - 1_000,
    });
    const owned = await return_for("expired-gift");
    expect(owned.data.thanks_receipt).toBe("/donations/expired-gift");
    const guest = await respond(
      owned.url,
      apply_cookies(owned.cookie, new Headers({ "set-cookie": expired }))
    );
    expect(guest.data.thanks_receipt).toBeNull();
    expect(composed_headers(guest).getSetCookie().join(";")).toContain(
      "Max-Age=0"
    );
    const { redirect, location, data } = await follow_return(
      "https://x/org/acme/winter?donation_id=expired-gift",
      expired
    );

    expect(location).toBe("/org/acme/winter");
    expect(redirect.headers.getSetCookie()).toEqual([]);
    expect(data.thanks_amount).toBeNull();
    expect(data.thanks_name).toBeNull();
    expect(data.thanks_receipt).toBeNull();
  });

  it("cleans a monthly Stripe setup redirect while keeping the campaign prefill", async () => {
    const npo = await org();
    await campaign(npo.id);
    const { location } = await follow_return(
      "https://x/org/acme/winter?frequency=monthly&setup_intent=seti_123&setup_intent_client_secret=seti_123_secret_abc&source_type=card&redirect_status=succeeded&ref=mail"
    );
    expect(location).toBe("/org/acme/winter?frequency=monthly&ref=mail");
  });

  it("cleans return details before the 404 without disclosing unavailable campaign slugs", async () => {
    const npo = await org();
    await campaign(npo.id);
    await unpublish(npo.id);
    for (const slug of ["gone", "WINTER"]) {
      const path = `/org/${npo.id}/${slug}`;
      const { location } = await return_redirect(
        `https://x${path}?donor_name=Ada&donation_id=private&payment_intent_client_secret=pi_secret&notice=stale&ref=mail`
      );
      expect(location).toBe(path + "?ref=mail");
      const missing = await respond("https://x" + location).catch(
        (e: unknown) => e
      );
      expect(missing).toBeInstanceOf(Response);
      expect((missing as Response).status).toBe(404);
    }
  });

  it("strips legacy return params via 303 without leaking an unowned donation", async () => {
    const npo = await org();
    await campaign(npo.id);
    await gift({
      id: "private-gift",
      email: "ada@test.com",
      status: "intent",
      name: "Ada Private",
    });

    const unowned = await follow_return(
      "https://x/org/Acme/winter?donation_amount=100&donation_currency=USD&donor_name=Ada%20Private&donation_id=private-gift&payment_method=card"
    );
    expect(unowned.location).toBe("/org/acme/winter");
    expect(unowned.redirect.headers.getSetCookie()).toEqual([]);
    expect(unowned.data.thanks_amount).toBeNull();
    expect(unowned.data.thanks_name).toBeNull();
    expect(unowned.data.thanks_receipt).toBeNull();

    // a signed-in donor who owns the row still sees their thank-you after the 303
    get_session.mockResolvedValue({
      user: { id: USER, email: "ADA@test.com", role: null },
    });
    const owned_by_session = await follow_return(
      "https://x/org/acme/winter?donation_amount=100&donation_currency=USD&donor_name=Ada%20Private&donation_id=private-gift"
    );
    expect_notice(owned_by_session.location);
    expect(owned_by_session.data.thanks_amount).toBe("$40");
    expect(owned_by_session.data.thanks_name).toBe("Ada Private");
    expect(owned_by_session.data.thanks_receipt).toBe(
      "/donations/private-gift"
    );

    // a different signed-in user cannot claim another donor's donation_id
    await gift({
      id: "other-gift",
      email: "other@test.com",
      status: "settled",
      name: "Chris",
    });
    get_session.mockResolvedValue({
      user: { id: "user-other", email: "other@test.com", role: null },
    });
    const wrong_user = await follow_return(
      "https://x/org/acme/winter?donation_id=private-gift"
    );
    expect(wrong_user.redirect.headers.getSetCookie()).toEqual([]);
    expect(wrong_user.data.thanks_amount).toBeNull();
    expect(wrong_user.data.thanks_receipt).toBeNull();

    // the same donor cannot claim a donation belonging to a different campaign
    await campaign(npo.id, { id: "camp-other", slug: "spring" });
    await gift({
      id: "other-camp-private",
      email: "ada@test.com",
      status: "intent",
      name: "Ada Private",
      campaign_id: "camp-other",
    });
    get_session.mockResolvedValue({
      user: { id: USER, email: "ada@test.com", role: null },
    });
    const wrong_campaign = await follow_return(
      "https://x/org/acme/winter?donation_id=other-camp-private"
    );
    expect(wrong_campaign.redirect.headers.getSetCookie()).toEqual([]);
    expect(wrong_campaign.data.thanks_amount).toBeNull();
    expect(wrong_campaign.data.thanks_receipt).toBeNull();
  });

  it("matches an explicit legacy donation_id against the donations cookie without falling back on mismatch", async () => {
    const npo = await org();
    await campaign(npo.id);
    await gift({
      id: "older-owned",
      email: "ada@test.com",
      status: "intent",
      name: "Older Ada",
      amount_base: 25,
    });
    await gift({
      id: "newer-owned",
      email: "ada@test.com",
      status: "intent",
      name: "Newer Ada",
      amount_base: 90,
    });
    await gift({
      id: "stranger-gift",
      email: "stranger@test.com",
      status: "intent",
      name: "Stranger",
      amount_base: 500,
    });

    const cookie = await owned_cookie("older-owned", "newer-owned");
    const explicit = await follow_return(
      "https://x/org/acme/winter?donation_id=older-owned",
      cookie
    );
    expect(explicit.data.thanks_amount).toBe("$25");
    expect(explicit.data.thanks_receipt).toBe("/donations/older-owned");

    const mismatch = await follow_return(
      "https://x/org/acme/winter?donation_id=stranger-gift",
      cookie
    );
    expect(mismatch.redirect.headers.getSetCookie()).toEqual([]);
    expect(mismatch.data.thanks_amount).toBeNull();
    expect(mismatch.data.thanks_receipt).toBeNull();
  });

  it("rejects unsigned and renamed notices and clears a stale notice for a missing gift", async () => {
    const npo = await org();
    await campaign(npo.id);
    await gift({
      id: "prior-gift",
      email: "ada@test.com",
      status: "intent",
      name: "Ada",
    });

    const notice = crypto.randomUUID();
    const forged_payload = btoa(
      JSON.stringify({
        notice,
        campaign_id: "camp-public",
        donation_id: "prior-gift",
      })
    );
    const forged = await respond(
      `https://x/org/acme/winter?notice=${notice}`,
      `bg-campaign-thanks-${notice}=${forged_payload}; ${await owned_cookie("prior-gift")}`
    );
    expect(forged.data.thanks_amount).toBeNull();
    expect(cache_control(forged)).toBe("private, no-store");

    const prior = await return_for("prior-gift");
    const original = expect_notice(prior.location);
    const renamed = await load(
      prior.url.replace(original, notice),
      prior.cookie.replace(original, notice)
    );
    expect(renamed.thanks_receipt).toBeNull();

    // cookie pointing to a deleted/missing donation clears on clean GET
    const { res: missing_res } = await return_for("deleted-gift");
    expect(missing_res.data.thanks_amount).toBeNull();
    const missing_headers = composed_headers(missing_res);
    expect(missing_headers.get("cache-control")).toBe("private, no-store");
    expect(missing_headers.getSetCookie().join(";")).toContain("Max-Age=0");
  });

  it("strips a stale notice on an unattributed return without clearing the original receipt", async () => {
    const npo = await org();
    await campaign(npo.id);
    await gift({
      id: "previous",
      email: "ada@test.com",
      status: "settled",
      name: "Ada",
    });
    const prior = await return_for("previous");
    expect(prior.data.thanks_receipt).toBe("/donations/previous");
    const bounce = await follow_return(prior.url + "&thanks=1", prior.cookie);
    expect(bounce.location).toBe("/org/acme/winter");
    expect(bounce.data.thanks_amount).toBeNull();
    expect(bounce.data.thanks_receipt).toBeNull();
    expect((await load(prior.url, bounce.cookie)).thanks_receipt).toBe(
      "/donations/previous"
    );
  });

  it("requires the signed selector to match the checkout and campaign and rejects unsigned grants", async () => {
    const npo = await org();
    await campaign(npo.id);
    await gift({
      id: "paid",
      email: "ada@test.com",
      status: "settled",
      name: "Ada",
    });
    const ticket = await checkout_ticket("paid");
    const grant = await owned_cookie("paid");
    const forged = btoa(JSON.stringify({ paid: Date.now() + 60000 }));
    const fake = btoa(
      JSON.stringify({
        marker: ticket.marker,
        campaign_id: "camp-public",
        donation_id: "paid",
      })
    );
    const unverified = await follow_return(
      ticket.url,
      `${grant}; bg-campaign-return-${ticket.marker}=${fake}`
    );
    expect(unverified.data.thanks_receipt).toBeNull();
    const wrong_campaign = await checkout_ticket("paid", "other");
    const different_marker = crypto.randomUUID();
    const renamed = ticket.cookie.replace(ticket.marker, different_marker);
    const wrong_marker = await follow_return(
      "https://x/org/acme/winter?thanks=" + different_marker,
      grant + "; " + renamed
    );
    expect(wrong_marker.data.thanks_receipt).toBeNull();
    const renamed_as_thanks = ticket.cookie.replace(
      `bg-campaign-return-${ticket.marker}`,
      `bg-campaign-thanks-${ticket.marker}`
    );
    const clean = await load(
      `https://x/org/acme/winter?notice=${ticket.marker}`,
      grant + "; " + renamed_as_thanks
    );
    expect(clean.thanks_receipt).toBeNull();
    const mismatch = await follow_return(
      wrong_campaign.url,
      grant + "; " + wrong_campaign.cookie
    );
    expect(mismatch.data.thanks_receipt).toBeNull();
    const unsigned = await follow_return(
      ticket.url,
      ticket.cookie + "; donations=" + forged
    );
    expect(unsigned.data.thanks_receipt).toBeNull();
    expect(unsigned.data.thanks_name).toBeNull();
    expect(unsigned.data.thanks_amount).toBeNull();
  });

  it("rechecks session access after the guest grant expires, including logout and account changes", async () => {
    const npo = await org();
    await campaign(npo.id);
    await gift({
      id: "late",
      email: "ada@test.com",
      status: "settled",
      name: "Ada",
    });
    const ticket = await checkout_ticket("late");
    const expired = await donations_cookie_for({ late: Date.now() - 1000 });
    get_session.mockResolvedValue({
      user: { id: USER, email: "ADA@test.com", role: null },
    });
    const owned = await follow_return(
      ticket.url,
      [ticket.cookie, expired].join("; ")
    );
    const url = owned.url;
    expect(owned.data.thanks_receipt).toBe("/donations/late");
    expect((await load(url, owned.cookie)).thanks_name).toBe("Ada");
    for (const user of [
      undefined,
      { id: "another", email: "other@test.com", role: null },
    ]) {
      get_session.mockResolvedValue({ user });
      const revisit = await respond(url, owned.cookie);
      expect(revisit.data).toMatchObject({
        thanks_receipt: null,
        thanks_amount: null,
        thanks_name: null,
        thanks_usd: null,
        thanks_settled: false,
        thanks_repeat: false,
        gift_failed: false,
      });
      expect(composed_headers(revisit).getSetCookie().join(";")).toContain(
        "Max-Age=0"
      );
    }
  });

  it("ignores a campaign thanks cookie minted for a different campaign", async () => {
    const npo = await org();
    await campaign(npo.id);
    await campaign(npo.id, { id: "camp-other", slug: "spring" });
    await gift({
      id: "other-camp-gift",
      email: "ada@test.com",
      status: "intent",
      name: "Ada",
      campaign_id: "camp-other",
    });

    const notice = crypto.randomUUID();
    const cookie = cookie_pair(
      await campaign_thanks_cookie(notice).serialize({
        notice,
        campaign_id: "camp-other",
        donation_id: "other-camp-gift",
      })
    );
    const res = await respond(
      `https://x/org/acme/winter?notice=${notice}`,
      cookie + "; " + (await owned_cookie("other-camp-gift"))
    );

    expect(res.data.thanks_amount).toBeNull();
    expect(res.data.thanks_name).toBeNull();
    expect(composed_headers(res).getSetCookie()).toEqual([]);
  });

  it("counts the same email once when an earlier gift on this campaign already settled", async () => {
    const npo = await org();
    await campaign(npo.id);
    await gift({
      id: "prior-ada",
      email: "Ada@test.com",
      status: "settled",
      name: "Not Ada",
    });
    await gift({
      id: "current-ada",
      email: " ada@test.com ",
      status: "intent",
      name: "Ada",
    });
    const cookie = await owned_cookie("current-ada");
    const { data: again } = await follow_return(
      "https://x/org/acme/winter?donation_id=current-ada",
      cookie
    );
    expect(again.thanks_repeat).toBe(true);
    expect(again.thanks_name).toBe("Ada");
    expect(again.thanks_settled).toBe(false);
    await test_db
      .current!.db.update(donation_donors)
      .set({ email: "bea@test.com" })
      .where(eq(donation_donors.donation_id, "current-ada"));
    const { data: other } = await follow_return(
      "https://x/org/acme/winter?donation_id=current-ada",
      cookie
    );
    expect(other.thanks_repeat).toBe(false);
  });

  it("counts two donors who share a display name", async () => {
    const npo = await org();
    await campaign(npo.id);
    await gift({
      id: "ada-one",
      email: "ada.one@test.com",
      status: "settled",
      name: "Ada",
    });
    await gift({
      id: "ada-two",
      email: "ada.two@test.com",
      status: "intent",
      name: "Ada",
    });
    const { data } = await return_for("ada-two");
    expect(data.thanks_repeat).toBe(false);
  });

  it("counts two Anonymous givers separately", async () => {
    const npo = await org();
    await campaign(npo.id);
    await gift({
      id: "anon-one",
      email: "anon.one@test.com",
      status: "settled",
      name: "Anonymous",
    });
    await gift({
      id: "anon-two",
      email: "anon.two@test.com",
      status: "intent",
      name: "Anonymous",
    });
    const { data } = await return_for("anon-two");
    expect(data.thanks_repeat).toBe(false);
    expect(data.thanks_name).toBe("You");
  });

  it("keeps the donor email off the loader payload", async () => {
    const npo = await org();
    await campaign(npo.id);
    await gift({
      id: "prior-secret",
      email: "repeat-secret@test.com",
      status: "settled",
      name: "Ada",
    });
    await gift({
      id: "current-secret",
      email: "repeat-secret@test.com",
      status: "intent",
      name: "Ada",
    });
    const { data } = await return_for("current-secret");
    expect(data.thanks_repeat).toBe(true);
    expect(email_keys(data)).toEqual([]);
    expect(JSON.stringify(data)).not.toContain("repeat-secret@test.com");
  });

  it("does not count a donor's only gift as a repeat of itself", async () => {
    const npo = await org();
    await campaign(npo.id);
    await gift({
      id: "only-ada",
      email: "ada@test.com",
      status: "settled",
      name: "Ada",
    });
    const { data } = await return_for("only-ada");
    expect(data.thanks_repeat).toBe(false);
  });

  it("ignores a settled gift on a different campaign", async () => {
    const npo = await org();
    await campaign(npo.id);
    await campaign(npo.id, { id: "camp-other", slug: "spring" });
    await gift({
      id: "elsewhere",
      email: "ada@test.com",
      status: "settled",
      name: "Ada",
      campaign_id: "camp-other",
    });
    await gift({
      id: "here",
      email: "ada@test.com",
      status: "intent",
      name: "Ada",
    });
    const { data } = await return_for("here");
    expect(data.thanks_repeat).toBe(false);
  });

  it("does not count an unfinished gift as an earlier donation", async () => {
    const npo = await org();
    await campaign(npo.id);
    await gift({
      id: "intent-prior",
      email: "ada@test.com",
      status: "intent",
      name: "Ada",
    });
    await gift({
      id: "intent-current",
      email: "ada@test.com",
      status: "intent",
      name: "Ada",
    });
    const { data } = await return_for("intent-current");
    expect(data.thanks_repeat).toBe(false);
  });

  it("does not count a return whose donation has no donor row", async () => {
    const npo = await org();
    await campaign(npo.id);
    await gift({
      id: "named-settled",
      email: "ada@test.com",
      status: "settled",
      name: "Ada",
    });
    await gift({
      id: "no-donor",
      email: "ada@test.com",
      status: "intent",
      name: "Ada",
      with_donor: false,
    });
    const { data } = await return_for("no-donor");
    expect(data.thanks_repeat).toBe(false);
    expect(data.thanks_name).toBe("You");
  });

  it("does not count a blank email as a repeat of another blank email", async () => {
    const npo = await org();
    await campaign(npo.id);
    await gift({
      id: "blank-prior",
      email: "   ",
      status: "settled",
      name: "Ada",
    });
    await gift({
      id: "blank-current",
      email: "   ",
      status: "intent",
      name: "Ada",
    });
    const { data } = await return_for("blank-current");
    expect(data.thanks_repeat).toBe(false);
  });

  it("reports a thanks gift settled when that donation is settled on this campaign", async () => {
    const npo = await org();
    await campaign(npo.id);
    const db = test_db.current!.db;
    await db.insert(donations).values({
      id: "settled-card",
      upusd: 80,
      status: "settled",
      amount_base: 80,
      amount_tip: 15,
      amount_fee_allowance: 5,
      currency: "USD",
      frequency: "one-time",
      source: "bg-marketplace",
      via: "stripe",
      campaign_id: "camp-public",
    });
    await db.insert(donation_donors).values({
      donation_id: "settled-card",
      email: "pat@test.com",
      name: "Pat",
    });
    const { data } = await return_for("settled-card");
    expect(data.thanks_amount).toBe("$100");
    expect(data.thanks_name).toBe("Pat");
    expect(data.thanks_usd).toBeNull();
    expect(data.thanks_settled).toBe(true);
  });

  it("counts a php return toward the raised line while that row is still created", async () => {
    const npo = await org();
    await campaign(npo.id);
    const db = test_db.current!.db;
    await db.insert(donations).values({
      id: "php-created",
      upusd: 50,
      status: "created",
      amount_base: 400,
      amount_tip: 60,
      amount_fee_allowance: 40,
      currency: "PHP",
      frequency: "one-time",
      source: "bg-marketplace",
      via: "stripe",
      campaign_id: "camp-public",
    });
    await db.insert(donation_donors).values({
      donation_id: "php-created",
      email: "ivy@test.com",
      name: "Ivy",
    });
    const { data } = await return_for("php-created");
    expect(data.thanks_amount).toBe("500 PHP");
    expect(data.thanks_name).toBe("Ivy");
    expect(data.thanks_usd).toBe(8);
    expect(data.thanks_settled).toBe(false);
  });

  it("shows a settled php gift and an unsettled php gift as the same dollars on the raised line and the donor feed", async () => {
    const npo = await org();
    await campaign(npo.id);
    const db = test_db.current!.db;
    // both message amounts are the gift's own currency. the feed divides by
    // upusd once, which is the dollars the raised line counts: settled net,
    // and the unsettled base while that row can still settle.
    await db.insert(donations).values([
      {
        id: "php-settled",
        upusd: 50,
        status: "settled",
        amount_base: 500,
        amount_tip: 0,
        amount_fee_allowance: 0,
        currency: "PHP",
        frequency: "one-time",
        source: "bg-marketplace",
        via: "stripe",
        campaign_id: "camp-public",
      },
      {
        id: "php-open",
        upusd: 50,
        status: "confirmed",
        amount_base: 250,
        amount_tip: 0,
        amount_fee_allowance: 0,
        currency: "PHP",
        frequency: "one-time",
        source: "bg-marketplace",
        via: "stripe",
        campaign_id: "camp-public",
      },
    ]);
    await db.insert(dists).values({
      id: "dist-php-settled",
      donation_id: "php-settled",
      status: "settled",
      date_created: "2026-02-01T00:00:00.000Z",
      to_id: npo.id,
      amount_denom: "USD",
      net: 10,
    });
    await db.insert(donation_messages).values([
      {
        id: "php-settled",
        donation_id: "php-settled",
        npo_id: String(npo.id),
        donor_name: "Settled",
        donor_message: "Salamat",
        date: "2026-02-01T00:00:00.000Z",
        amount: 500,
      },
      {
        id: "php-open",
        donation_id: "php-open",
        npo_id: String(npo.id),
        donor_name: "Open",
        donor_message: "Pending",
        date: "2026-03-01T00:00:00.000Z",
        amount: 250,
      },
    ]);
    const { data } = await return_for("php-open");
    expect(data.campaign.raised).toBe(10);
    expect(data.thanks_usd).toBe(5);
    expect(data.thanks_settled).toBe(false);
    const shown = shown_totals({
      raised: data.campaign.raised,
      donors: data.donor_count,
      thanks_usd: data.thanks_usd,
      already_settled: data.thanks_settled,
      repeat_donor: data.thanks_repeat,
    });
    const feed = await npo_donors(String(npo.id), undefined, "camp-public");
    const amounts = feed.items.map((item) => item.amount);
    expect(amounts).toEqual([5, 10]);
    const total = amounts.reduce<number>((sum, n) => sum + (n ?? 0), 0);
    expect(total).toBe(shown.raised);
  });

  it("strips stripe params and clears the failure cookie after a failed bank redirect", async () => {
    const npo = await org();
    await campaign(npo.id);
    await test_db.current!.db.insert(donations).values({
      id: "php-intent",
      upusd: 50,
      status: "intent",
      amount_base: 500,
      amount_tip: 15,
      amount_fee_allowance: 5,
      currency: "PHP",
      frequency: "one-time",
      source: "bg-marketplace",
      via: "stripe",
      campaign_id: "camp-public",
    });
    const ticket = await checkout_ticket("php-intent");
    const { location, res, data, url, cookie } = await follow_return(
      ticket.url +
        "&payment_intent=pi_123&payment_intent_client_secret=pi_123_secret_abc&redirect_status=failed",
      ticket.cookie + "; " + (await owned_cookie("php-intent"))
    );
    expect(expect_notice(location)).not.toBe(ticket.marker);
    expect(data.thanks_amount).toBeNull();
    expect(data.thanks_usd).toBeNull();
    expect(data.gift_failed).toBe(true);
    expect(data.thanks_receipt).toBeNull();
    const out_headers = composed_headers(res);
    expect(out_headers.get("cache-control")).toBe("private, no-store");
    expect(out_headers.getSetCookie().join(";")).toContain("Max-Age=0");
    expect((await load(url, cookie)).gift_failed).toBe(false);
  });

  it.each(["failed", "cancelled", "expired", "refunded", "refunded_loss"])(
    "clears the receipt and preview on refresh after the gift becomes %s",
    async (status) => {
      const npo = await org();
      await campaign(npo.id);
      const refunded = status.startsWith("refunded");
      await gift({
        id: "earlier",
        status: "settled",
        email: "ada@test.com",
        name: "Ada",
      });
      await gift({
        id: "current",
        status: refunded ? "settled" : "intent",
        email: "ada@test.com",
        name: "Ada",
      });
      const owned = await return_for("current");
      expect(owned.data.thanks_receipt).toBe("/donations/current");
      expect(owned.data.thanks_repeat).toBe(true);
      expect(owned.data.thanks_usd).toBe(refunded ? null : 1);
      await test_db
        .current!.db.update(donations)
        .set({ status })
        .where(eq(donations.id, "current"));
      const revisit = await respond(owned.url, owned.cookie);
      expect(revisit.data).toMatchObject({
        thanks_amount: null,
        thanks_receipt: null,
        thanks_name: null,
        thanks_usd: null,
        thanks_settled: false,
        thanks_repeat: false,
        gift_failed: status === "failed",
      });
      expect(composed_headers(revisit).getSetCookie().join(";")).toContain(
        "Max-Age=0"
      );
    }
  );

  it("counts a confirmed gift as its base, not the charge", async () => {
    const npo = await org();
    await campaign(npo.id);
    await test_db.current!.db.insert(donations).values({
      id: "confirmed-card",
      upusd: 1,
      status: "confirmed",
      amount_base: 80,
      amount_tip: 15,
      amount_fee_allowance: 5,
      currency: "USD",
      frequency: "one-time",
      source: "bg-marketplace",
      via: "stripe",
      campaign_id: "camp-public",
    });
    const { data } = await return_for("confirmed-card");
    expect(data.thanks_amount).toBe("$100");
    expect(data.thanks_usd).toBe(80);
  });

  it("handles padded redirect_status=failed and keeps the raised line unchanged", async () => {
    const npo = await org();
    await campaign(npo.id);
    const { data: padded } = await follow_return(
      `https://x/org/acme/winter?thanks=1&redirect_status=${encodeURIComponent(" failed ")}`
    );
    expect(padded.thanks_amount).toBeNull();
    expect(padded.thanks_usd).toBeNull();
    expect(padded.gift_failed).toBe(true);
  });

  it("ignores an owned donation that belongs to another campaign", async () => {
    const npo = await org();
    await campaign(npo.id);
    await campaign(npo.id, { id: "camp-other", slug: "spring" });
    await test_db.current!.db.insert(donations).values({
      id: "settled-elsewhere",
      upusd: 80,
      status: "settled",
      amount_base: 80,
      amount_tip: 15,
      amount_fee_allowance: 5,
      currency: "USD",
      frequency: "one-time",
      source: "bg-marketplace",
      via: "stripe",
      campaign_id: "camp-other",
    });
    const { redirect, data } = await follow_return(
      "https://x/org/acme/winter?donation_id=settled-elsewhere",
      await owned_cookie("settled-elsewhere")
    );
    expect(redirect.headers.getSetCookie()).toEqual([]);
    expect(data.thanks_amount).toBeNull();
    expect(data.thanks_usd).toBeNull();
    expect(data.thanks_settled).toBe(false);
  });

  it("marks an ended campaign and a live campaign past its end as closed", async () => {
    const npo = await org();
    await campaign(npo.id, { id: "ended", slug: "ended", status: "ended" });
    await campaign(npo.id, {
      id: "past",
      slug: "past",
      status: "live",
      ends_at: "2020-01-01T00:00:00.000Z",
    });
    const ended = await load("https://x/org/acme/ended");
    const past = await load("https://x/org/acme/past");
    expect(ended.closed).toBe(true);
    expect(past.closed).toBe(true);
  });

  describe("a campaign a supporter started", () => {
    const SUPPORTER = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const SUPPORTER_EMAIL = "maren.osei@example.com";
    const END_MESSAGE = "The winter program is fully funded.";

    /** the page and its request, approved or not; only an approved one is a
     * campaign */
    async function started(
      npo_id: number,
      o: {
        state: "draft" | "waiting" | "declined" | "approved";
        ended_at?: string;
      }
    ) {
      const db = test_db.current!.db;
      await db.insert(user).values({
        id: SUPPORTER,
        name: "Maren Osei",
        email: SUPPORTER_EMAIL,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        first_name: "Maren",
        last_name: "Osei",
      });
      if (o.state === "approved") {
        await campaign(npo_id, { status: o.ended_at ? "ended" : "live" });
        await db
          .update(campaigns)
          .set({ creator_id: SUPPORTER })
          .where(eq(campaigns.id, "camp-public"));
      }
      await db.insert(supporter_campaigns).values({
        id: "camp-public",
        npo_id,
        supporter_id: SUPPORTER,
        state: o.state,
        page:
          o.state === "approved"
            ? null
            : {
                name: "Winter drive",
                slug: "winter",
                story: "",
                story_text: "",
                videos: [],
                banner: null,
                target_number: null,
                target_smart: null,
                ends_at: null,
                increments: [],
              },
        ...(o.state === "waiting"
          ? { request_id: "req-1", sent_at: "2026-12-01T00:00:00.000Z" }
          : {}),
        ...(o.ended_at
          ? {
              ended_at: o.ended_at,
              ended_by: "npo" as const,
              ended_message: END_MESSAGE,
            }
          : {}),
      });
    }

    it("names who started it", async () => {
      const npo = await org();
      await started(npo.id, { state: "approved" });

      const data = await load("https://x/org/acme/winter");

      expect(data.started_by).toBe("Maren Osei");
    });

    it("names nobody on the nonprofit's own campaign", async () => {
      const npo = await org();
      await campaign(npo.id);

      const data = await load("https://x/org/acme/winter");

      expect(data.started_by).toBeNull();
    });

    it("carries the stored ended date, and neither who ended it, their message nor the supporter's email", async () => {
      const npo = await org();
      const ended_at = "2026-12-21T15:00:00.000Z";
      await started(npo.id, { state: "approved", ended_at });

      const data = await load("https://x/org/acme/winter");

      expect(data.closed).toBe(true);
      expect(Date.parse(data.ended_at ?? "")).toBe(Date.parse(ended_at));
      const sent = JSON.stringify(data);
      expect(sent).toContain("Maren Osei");
      expect(sent).not.toContain("ended_by");
      expect(sent).not.toContain(END_MESSAGE);
      expect(sent).not.toContain(SUPPORTER_EMAIL);
    });

    it.each(["draft", "waiting", "declined"] as const)(
      "answers a %s one exactly like a link nobody uses",
      async (state) => {
        const npo = await org();
        await started(npo.id, { state });
        const answer = async (slug: string) => {
          const res = await respond(`https://x/org/acme/${slug}`).catch(
            (e: unknown) => e
          );
          if (!(res instanceof Response)) return "served";
          return {
            status: res.status,
            headers: [...res.headers],
            body: await res.text(),
          };
        };

        const hidden = await answer("winter");

        expect(hidden).toMatchObject({ status: 404 });
        expect(hidden).toEqual(await answer("missing"));
      }
    );
  });
});

describe("campaign page structured data", () => {
  type Descriptor = Record<string, any>;
  async function meta_of(url: string) {
    const u = new URL(url);
    const params = {
      org: u.pathname.split("/")[2]!,
      campaign: u.pathname.split("/")[3]!,
    };
    const loaderData = await load(url);
    return (meta as any)({ loaderData, params }) as Descriptor[];
  }
  const lds_of = (ds: Descriptor[]) =>
    ds.filter((d) => "script:ld+json" in d).map((d) => d["script:ld+json"]);

  it("describes a public campaign as a project of its 501(c)(3) owner", async () => {
    const npo = await org(true, "https://acme.example");
    await test_db
      .current!.db.update(npos)
      .set({ logo: "https://cdn.example/org-logo.png" })
      .where(eq(npos.id, npo.id));
    await campaign(npo.id);
    await test_db
      .current!.db.update(campaigns)
      .set({
        target_number: 5000,
        banner: "https://cdn.example/hero.png",
        logo: "https://cdn.example/mark.png",
        description_pt: JSON.stringify([
          {
            _type: "block",
            _key: "a",
            style: "normal",
            markDefs: [],
            children: [
              { _type: "span", _key: "b", text: "Coats for kids.", marks: [] },
            ],
          },
        ]),
      })
      .where(eq(campaigns.id, "camp-public"));
    await test_db.current!.db.insert(registrations).values({
      id: "approved-ld",
      r_id: "approved-ld@test.com",
      status: "03",
      o_type: "501c3",
      o_ein: "22-2222222",
      status_approved_npo_id: npo.id,
    });

    const ds = await meta_of("https://x/org/acme/winter");
    const page = "https://x/org/acme/winter";
    const org_url = `${base_url}/org/acme`;

    expect(lds_of(ds)).toEqual([
      {
        "@context": "https://schema.org",
        "@type": "WebPage",
        url: page,
        name: "Winter drive",
        about: {
          "@type": "Project",
          "@id": `${page}#campaign`,
          name: "Winter drive",
          description: "Coats for kids.",
          image: "https://cdn.example/hero.png",
          url: page,
          parentOrganization: {
            "@type": "NGO",
            "@id": `${org_url}#org`,
            name: "Acme",
            url: org_url,
            logo: "https://cdn.example/org-logo.png",
            address: {
              "@type": "PostalAddress",
              addressCountry: "United States",
            },
            sameAs: ["https://acme.example"],
            taxID: "22-2222222",
            nonprofitStatus: "Nonprofit501c3",
          },
          additionalProperty: [
            {
              "@type": "PropertyValue",
              name: "Fundraising goal",
              value: {
                "@type": "MonetaryAmount",
                currency: "USD",
                value: 5000,
              },
            },
            {
              "@type": "PropertyValue",
              name: "Amount raised",
              value: { "@type": "MonetaryAmount", currency: "USD", value: 0 },
            },
          ],
          potentialAction: {
            "@type": "DonateAction",
            recipient: { "@id": `${org_url}#org` },
            target: [{ "@type": "EntryPoint", urlTemplate: page }],
          },
        },
        subjectOf: [
          {
            "@type": "WebPage",
            name: "Better Giving agent guide",
            url: `${base_url}/agents`,
          },
          {
            "@type": "CreativeWork",
            name: "llms.txt",
            url: `${base_url}/llms.txt`,
            encodingFormat: "text/plain",
          },
        ],
      },
    ]);
    expect(ds.filter((d) => d.rel === "describedby")).toEqual([
      {
        tagName: "link",
        rel: "describedby",
        type: "text/plain",
        href: `${base_url}/llms.txt`,
      },
    ]);
  });

  it("names a us owner's registration number as its tax id when no approved 501(c)(3) backs it", async () => {
    const npo = await org();
    await campaign(npo.id);

    const ds = await meta_of("https://x/org/acme/winter");
    const [page] = lds_of(ds);

    expect(page.about.parentOrganization.taxID).toBe("EIN-PUBLIC");
    expect(page.about.parentOrganization).not.toHaveProperty("nonprofitStatus");
  });

  it("states what the campaign raised, to the cent, against its smart goal", async () => {
    const npo = await org();
    await campaign(npo.id);
    const db = test_db.current!.db;
    await db
      .update(campaigns)
      .set({ target_smart: true })
      .where(eq(campaigns.id, "camp-public"));
    await gift({
      id: "raised-1",
      email: "a@test.com",
      status: "settled",
      name: "A",
    });
    await db.insert(dists).values({
      id: "dist-raised-1",
      donation_id: "raised-1",
      status: "settled",
      date_created: "2026-02-01T00:00:00.000Z",
      to_id: npo.id,
      amount_denom: "USD",
      net: 1234.567,
    });

    const [page] = lds_of(await meta_of("https://x/org/acme/winter"));

    expect(page.about.additionalProperty).toEqual([
      expect.objectContaining({
        name: "Fundraising goal",
        value: expect.objectContaining({ value: 1600 }),
      }),
      expect.objectContaining({
        name: "Amount raised",
        value: expect.objectContaining({ value: 1234.57 }),
      }),
    ]);
  });

  it.each([
    { case: "ended", o: { status: "ended" as const } },
    { case: "past its end date", o: { ends_at: "2020-01-01T00:00:00.000Z" } },
  ])(
    "describes a campaign $case but offers no way to donate to it",
    async ({ o }) => {
      const npo = await org();
      await campaign(npo.id, o);

      const ds = await meta_of("https://x/org/acme/winter");
      const [page] = lds_of(ds);

      expect(page.about).toMatchObject({
        "@type": "Project",
        name: "Winter drive",
        parentOrganization: { name: "Acme" },
      });
      expect(page.about).not.toHaveProperty("potentialAction");
      expect(ds.filter((d) => d.rel === "describedby")).toHaveLength(1);
    }
  );

  it("joins the owner's profile node at the stored slugs (another case redirects there)", async () => {
    const npo = await org();
    await campaign(npo.id);

    const [page] = lds_of(await meta_of("https://x/org/acme/winter"));

    expect(page.about.parentOrganization).toMatchObject({
      "@id": `${base_url}/org/acme#org`,
      url: `${base_url}/org/acme`,
    });
  });

  it("gives a preview of an unpublished owner's campaign no structured data", async () => {
    const npo = await org();
    await test_db
      .current!.db.update(npos)
      .set({ published: false })
      .where(eq(npos.id, npo.id));
    await campaign(npo.id);
    get_session.mockResolvedValue({ user: { id: USER, role: "admin" } });

    const ds = await meta_of("https://x/org/acme/winter");

    expect(ds[0]).toEqual({ title: "Winter drive - Better Giving" });
    expect(lds_of(ds)).toEqual([]);
    expect(ds.filter((d) => d.rel === "describedby")).toEqual([]);
  });
});
