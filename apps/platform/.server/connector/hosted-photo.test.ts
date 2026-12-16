import { createHash } from "node:crypto";
import { env as worker_env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { reset_rate_limits } from "#/.server/auth/rate-limit";
import { seed_npo, seed_user } from "#/__tests__/fixtures/funds";
import { photo_too_large } from "@/constants/upload";
import { FakeHosting } from "../hosting/fake";
import { provision_site } from "../hosting/provision";
import type { DbOrTx } from "../pg/queries/helpers";
import { user } from "../pg/schema/auth";
import { hosted_photo_links, hosted_sites } from "../pg/schema/hosted-sites";
import { npos } from "../pg/schema/npo";
import {
  partner_keys,
  partner_tenants,
  partner_webhook_endpoints,
} from "../pg/schema/partner";
import { user_npo_memberships } from "../pg/schema/user";
import { create_test_db, type TestDb } from "../pg/test-utils/pglite";
import { PHOTO_TYPE_REFUSED } from "./photo-file";

const report_error = vi.hoisted(() => vi.fn());
vi.mock("#/errors/report", () => ({ report_error }));

const gate = vi.hoisted(() => ({ npo_id: 0 }));
vi.mock("./gate", async (actual) => ({
  ...(await actual<typeof import("./gate")>()),
  require_live_key: async () => ({
    id: "k1",
    npo_id: gate.npo_id,
    allowed_by: "u1",
  }),
  reserve_keyed: () => ({}),
}));

const { PHOTO_LINK_TTL_MS } = await import("./photo-links");
const { open_key } = await import("./http");
// the photo route asks for the link swap itself
const link_key = (request: Request) =>
  open_key(as_db(t.db), request, { photo_link: true });
const { read_photo_page, save_photo } = await import("./photo-page");

let t: TestDb;
const as_db = (x: unknown) => x as DbOrTx;

beforeAll(async () => {
  t = await create_test_db();
}, 30_000);

afterAll(async () => {
  await t?.client.close();
});

const fetch_mock = vi.fn();
const SITE_TOKEN = "S".repeat(43);
const SITE_UPLOAD = "https://hope-water.better.giving/photo";
const SITE_LINK = `${SITE_UPLOAD}/${SITE_TOKEN}`;
const minutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();

beforeEach(async () => {
  await t.db.delete(hosted_photo_links);
  await t.db.delete(hosted_sites);
  await t.db.delete(partner_webhook_endpoints);
  await t.db.delete(partner_keys);
  await t.db.delete(partner_tenants);
  await t.db.delete(user_npo_memberships);
  await t.db.delete(npos);
  await t.db.delete(user);
  report_error.mockClear();
  // the page's per-address upload quota is shared by every test here
  reset_rate_limits();
  fetch_mock.mockReset();
  vi.stubGlobal("fetch", fetch_mock);
});

afterEach(() => {
  delete (worker_env as Record<string, unknown>).TENANT_INGRESS;
  vi.unstubAllGlobals();
});

let n = 0;
async function hosted_npo() {
  const npo = (await seed_npo(t.db, {
    slug: "hope-water",
    name: "Hope Water",
    registration_number: `EIN-HP${++n}`,
  }))!;
  const u = (await seed_user(t.db, `admin-${n}@hope.test`))!;
  await t.db
    .insert(user_npo_memberships)
    .values({ user_id: u.id, npo_id: npo.id });
  await provision_site({
    db: as_db(t.db),
    hosting: new FakeHosting(),
    npo_id: npo.id,
    by: null,
    send: {
      transport: async () => ({ status: 204, reason: null, excerpt: "" }),
    } as never,
  });
  gate.npo_id = npo.id;
  return npo;
}

/** the link Platform hands the connector, for a site that answered `site_link` */
async function make_link(
  site_answer: Record<string, unknown> = {},
  // what the site answers to the campaign read; by default it has no such campaign
  campaign: Response = Response.json({ code: "not_found" }, { status: 404 })
) {
  fetch_mock.mockResolvedValueOnce(
    Response.json(
      {
        url: SITE_LINK,
        token: SITE_TOKEN,
        expires_at: minutes(30),
        ...site_answer,
      },
      { status: 201 }
    )
  );
  fetch_mock.mockResolvedValueOnce(campaign);
  const res = (await link_key(
    new Request("https://bg.test/connector/v1/photos/upload-link", {
      method: "POST",
      body: JSON.stringify({ target: { kind: "campaign", id: "c1" } }),
      headers: {
        "content-type": "application/json",
        authorization: "Bearer cnk_platform_key",
      },
    })
  )) as Response;
  return res;
}

const token_of = (url: string) => new URL(url).searchParams.get("token") ?? "";

const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4,
]);
const upload = (token: string) => {
  const form = new FormData();
  form.set("photo", new File([PNG], "banner.png", { type: "image/png" }));
  return save_photo(
    as_db(t.db),
    new Request(`https://bg.test/photo-upload?token=${token}`, {
      method: "POST",
      body: form,
      headers: { "x-forwarded-for": "198.51.100.7" },
    }),
    token
  );
};

describe("the link the connector is given", () => {
  test("is a Platform page, never the site's origin or token", async () => {
    const npo = await hosted_npo();

    const res = await make_link();

    expect(res.status).toBe(201);
    const text = await res.text();
    const body = JSON.parse(text);
    expect(body.url).toMatch(/\/photo-upload\?token=[A-Za-z0-9_-]{43}$/);
    expect(new URL(body.url).host).not.toContain("better.giving");
    expect(text).not.toContain("hope-water");
    expect(text).not.toContain(SITE_TOKEN);
    // the site token is stored sealed, keyed by the hash of Platform's token
    const [row] = await t.db.select().from(hosted_photo_links);
    expect(row.npo_id).toBe(npo.id);
    expect(row.site_token_sealed).not.toContain(SITE_TOKEN);
    expect(row.token_hash).toBe(
      createHash("sha256").update(token_of(body.url)).digest("hex")
    );
  });

  test("lasts no longer than the site's link or Platform's window", async () => {
    await hosted_npo();
    const short = JSON.parse(
      await (await make_link({ expires_at: minutes(10) })).text()
    );
    expect(Date.parse(short.expires_at) - Date.now()).toBeLessThanOrEqual(
      10 * 60_000
    );
    const long = JSON.parse(
      await (await make_link({ expires_at: minutes(600) })).text()
    );
    expect(Date.parse(long.expires_at) - Date.now()).toBeLessThanOrEqual(
      PHOTO_LINK_TTL_MS
    );
  });

  test("a trailing slash or other case still gets a Platform link", async () => {
    await hosted_npo();
    for (const path of [
      "/connector/v1/photos/upload-link/",
      "/connector/v1/Photos/Upload-Link",
    ]) {
      fetch_mock.mockResolvedValueOnce(
        Response.json(
          { url: SITE_LINK, expires_at: minutes(30) },
          { status: 201 }
        )
      );
      const res = (await link_key(
        new Request(`https://bg.test${path}`, {
          method: "POST",
          body: "{}",
          headers: { authorization: "Bearer cnk_platform_key" },
        })
      )) as Response;
      expect(res.status).toBe(201);
      expect((await res.json()).url).toContain("/photo-upload?token=");
    }
  });

  test("prefers an explicit token field and falls back to the url path when omitted", async () => {
    await hosted_npo();
    const explicit_token = "E".repeat(43);

    // when both `url` and `token` are present, the explicit `token` wins
    const with_both = await make_link({
      url: SITE_LINK,
      token: explicit_token,
    });
    expect(with_both.status).toBe(201);
    const first_url = (await with_both.json()).url;
    fetch_mock.mockClear();
    fetch_mock.mockResolvedValueOnce(
      Response.json({ placed: true }, { status: 200 })
    );
    await upload(token_of(first_url));
    expect(fetch_mock.mock.calls[0]![0]).toBe(SITE_UPLOAD);
    expect(
      new Headers(fetch_mock.mock.calls[0]![1].headers).get("authorization")
    ).toBe(`Bearer ${explicit_token}`);

    const token_only = await make_link({
      url: undefined,
      token: explicit_token,
    });
    expect(token_only.status).toBe(201);

    const legacy = await make_link({ token: undefined });
    expect(legacy.status).toBe(201);
    const legacy_url = (await legacy.json()).url;
    fetch_mock.mockClear();
    fetch_mock.mockResolvedValueOnce(
      Response.json({ placed: true }, { status: 200 })
    );
    await upload(token_of(legacy_url));
    expect(fetch_mock.mock.calls[0]![0]).toBe(SITE_UPLOAD);
    expect(
      new Headers(fetch_mock.mock.calls[0]![1].headers).get("authorization")
    ).toBe(`Bearer ${SITE_TOKEN}`);
  });

  test("an answer naming another host or a malformed token is not handed on", async () => {
    await hosted_npo();

    const wrong_host = await make_link({
      url: `https://evil.example/photo/${SITE_TOKEN}`,
    });
    expect(wrong_host.status).toBe(502);

    // wrong_host failed before the campaign read, so drop its queued mock
    fetch_mock.mockReset();
    const bad_token = await make_link({ token: "bad token\r\n" });
    expect(bad_token.status).toBe(502);

    expect(await t.db.select().from(hosted_photo_links)).toHaveLength(0);
  });

  test("the site's refusal comes back as it was sent", async () => {
    await hosted_npo();
    fetch_mock.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: "not_found", status: 404 }), {
        status: 404,
        headers: { "content-type": "application/problem+json" },
      })
    );

    const res = (await link_key(
      new Request("https://bg.test/connector/v1/photos/upload-link", {
        method: "POST",
        body: "{}",
        headers: { authorization: "Bearer cnk_platform_key" },
      })
    )) as Response;

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ code: "not_found", status: 404 });
  });
});

describe("the campaign the page names", () => {
  test("is read from the site with its key, stored on the link, and shown", async () => {
    const npo = await hosted_npo();

    const res = await make_link(
      {},
      Response.json({ id: "c1", title: "  Wells for Hope " })
    );
    const { url } = await res.json();

    const [, read_init] = fetch_mock.mock.calls[1];
    expect(fetch_mock.mock.calls[1][0]).toBe(
      "https://hope-water.better.giving/connector/v1/campaigns/c1"
    );
    expect(read_init.method).toBe("GET");
    expect(read_init.headers.get("authorization")).toMatch(/^Bearer \S+$/);
    const [row] = await t.db.select().from(hosted_photo_links);
    expect(row.npo_id).toBe(npo.id);
    expect(row.campaign_name).toBe("Wells for Hope");
    const page = await read_photo_page(as_db(t.db), token_of(url));
    expect(page.page).toMatchObject({
      state: "ready",
      campaign: "Wells for Hope",
    });
  });

  test.each([
    [
      "the site does not know the campaign",
      () => Response.json({}, { status: 404 }),
    ],
    ["the site is down", () => Response.json({}, { status: 503 })],
    ["the answer has no title", () => Response.json({ id: "c1" })],
    ["the answer is not json", () => new Response("<html>", { status: 200 })],
  ])(
    "the link is still made and names the nonprofit when %s",
    async (_, answer) => {
      await hosted_npo();

      const res = await make_link({}, answer());

      expect(res.status).toBe(201);
      const { url } = await res.json();
      const [row] = await t.db.select().from(hosted_photo_links);
      expect(row.campaign_name).toBeNull();
      expect(
        (await read_photo_page(as_db(t.db), token_of(url))).page
      ).toMatchObject({ campaign: "Hope Water" });
    }
  );

  test("the link is still made when the read throws", async () => {
    await hosted_npo();
    fetch_mock.mockResolvedValueOnce(
      Response.json(
        { url: SITE_LINK, expires_at: minutes(30) },
        { status: 201 }
      )
    );
    fetch_mock.mockRejectedValueOnce(new TypeError("fetch failed"));

    const res = (await link_key(
      new Request("https://bg.test/connector/v1/photos/upload-link", {
        method: "POST",
        body: JSON.stringify({ target: { kind: "campaign", id: "c1" } }),
        headers: { authorization: "Bearer cnk_platform_key" },
      })
    )) as Response;

    expect(res.status).toBe(201);
  });

  test("a saved page and an upload answer carry the campaign name too", async () => {
    await hosted_npo();
    const { url } = await (
      await make_link({}, Response.json({ title: "Wells for Hope" }))
    ).json();
    fetch_mock.mockClear();
    fetch_mock.mockResolvedValueOnce(new Response("ok", { status: 200 }));

    const saved = await upload(token_of(url));

    expect(saved.page).toMatchObject({
      state: "saved",
      campaign: "Wells for Hope",
    });
  });
});

describe("the upload page", () => {
  test("shows the page ready for a live link", async () => {
    await hosted_npo();
    const { url } = await (await make_link()).json();

    const page = await read_photo_page(as_db(t.db), token_of(url));

    expect(page.status).toBe(200);
    expect(page.page).toMatchObject({ state: "ready", campaign: "Hope Water" });
  });

  test("passes one upload to the site with the site's token, then refuses a second", async () => {
    await hosted_npo();
    const { url } = await (await make_link()).json();
    const token = token_of(url);
    fetch_mock.mockClear();
    fetch_mock.mockResolvedValueOnce(new Response("ok", { status: 200 }));

    const first = await upload(token);

    expect(first.status).toBe(200);
    expect(first.page).toMatchObject({ state: "saved", photo: null });
    const [site_url, init] = fetch_mock.mock.calls[0];
    expect(site_url).toBe(SITE_UPLOAD);
    expect(site_url).not.toContain(SITE_TOKEN);
    expect(new Headers(init.headers).get("authorization")).toBe(
      `Bearer ${SITE_TOKEN}`
    );
    expect(init.method).toBe("POST");
    const sent = (init.body as FormData).get("file") as File;
    expect(sent).toBeInstanceOf(File);
    expect(sent.type).toBe("image/png");
    expect(sent.name).toBe("banner.png");
    expect(sent.size).toBe(PNG.length);

    const second = await upload(token);
    expect(fetch_mock).toHaveBeenCalledOnce();
    expect(second.page.state).toBe("saved");
    const [row] = await t.db.select().from(hosted_photo_links);
    expect(row.saved_at).not.toBeNull();
  });

  test("an expired link is refused and nothing is sent", async () => {
    await hosted_npo();
    const { url } = await (await make_link()).json();
    const token = token_of(url);
    await t.db
      .update(hosted_photo_links)
      .set({ expires_at: minutes(-1) })
      .where(eq(hosted_photo_links.npo_id, gate.npo_id));
    fetch_mock.mockClear();

    const res = await upload(token);

    expect(res.status).toBe(404);
    expect(res.page.state).toBe("gone");
    expect(fetch_mock).not.toHaveBeenCalled();
  });

  test("a file that is not a photo is refused before the link is used", async () => {
    await hosted_npo();
    const { url } = await (await make_link()).json();
    const token = token_of(url);
    fetch_mock.mockClear();
    const form = new FormData();
    form.set(
      "photo",
      new File(["not an image"], "x.png", { type: "image/png" })
    );

    const res = await save_photo(
      as_db(t.db),
      new Request(`https://bg.test/photo-upload?token=${token}`, {
        method: "POST",
        body: form,
        headers: { "x-forwarded-for": "198.51.100.8" },
      }),
      token
    );

    expect(res.status).toBe(415);
    expect(fetch_mock).not.toHaveBeenCalled();
    expect((await read_photo_page(as_db(t.db), token)).page.state).toBe(
      "ready"
    );
  });

  test("a site that spent its link shows the link gone", async () => {
    await hosted_npo();
    const { url } = await (await make_link()).json();
    fetch_mock.mockClear();
    fetch_mock.mockResolvedValueOnce(new Response("gone", { status: 410 }));

    const res = await upload(token_of(url));

    expect(res.status).toBe(404);
    expect(res.page.state).toBe("gone");
  });

  test.each([404, 410])(
    "a site answering %s reads as a used or expired link, on reload too",
    async (status) => {
      await hosted_npo();
      const { url } = await (await make_link()).json();
      fetch_mock.mockClear();
      fetch_mock.mockResolvedValueOnce(new Response("x", { status }));

      const res = await upload(token_of(url));

      expect(res.status).toBe(404);
      expect(res.page.state).toBe("gone");
      expect(report_error).not.toHaveBeenCalled();
      const reload = await read_photo_page(as_db(t.db), token_of(url));
      expect(reload.page.state).toBe("gone");
    }
  );

  test.each([400, 415, 422])(
    "a site answering %s reads as the classic file type message and the link stays usable",
    async (status) => {
      await hosted_npo();
      const { url } = await (await make_link()).json();
      const token = token_of(url);
      fetch_mock.mockClear();
      fetch_mock.mockResolvedValueOnce(
        new Response("site words that are not relayed", { status })
      );

      const res = await upload(token);

      expect(res.status).toBe(415);
      expect(res.page).toEqual({
        state: "ready",
        campaign: "Hope Water",
        error: "Choose a JPEG, PNG or WebP photo.",
      });
      fetch_mock.mockResolvedValueOnce(new Response("ok", { status: 200 }));
      expect((await upload(token)).page.state).toBe("saved");
    }
  );

  test.each([401, 403, 409])(
    "repeated %s refusals are reported once for the nonprofit, and a saved photo re-arms it",
    async (status) => {
      await hosted_npo();
      const refuse = async () => {
        const { url } = await (await make_link()).json();
        fetch_mock.mockClear();
        fetch_mock.mockResolvedValueOnce(new Response("no", { status }));
        const res = await upload(token_of(url));
        expect(res.page.state).toBe("failed");
        return token_of(url);
      };

      await refuse();
      await refuse();
      expect(report_error).toHaveBeenCalledOnce();
      expect(report_error.mock.calls[0][1]).toMatchObject({ status });

      // the site takes a photo again: a later refusal is news once more
      const { url } = await (await make_link()).json();
      fetch_mock.mockResolvedValueOnce(new Response("ok", { status: 200 }));
      expect((await upload(token_of(url))).page.state).toBe("saved");
      await refuse();
      expect(report_error).toHaveBeenCalledTimes(2);
    }
  );

  test("a 5xx is reported on every answer, and does not use up the standing-refusal report", async () => {
    await hosted_npo();
    for (const status of [503, 503, 403]) {
      const { url } = await (await make_link()).json();
      fetch_mock.mockClear();
      fetch_mock.mockResolvedValueOnce(new Response("x", { status }));
      await upload(token_of(url));
    }
    expect(report_error).toHaveBeenCalledTimes(3);
  });

  test("a 429 is reported on every refusal", async () => {
    await hosted_npo();
    for (let i = 0; i < 2; i++) {
      const { url } = await (await make_link()).json();
      fetch_mock.mockClear();
      fetch_mock.mockResolvedValueOnce(new Response("slow", { status: 429 }));
      await upload(token_of(url));
    }
    expect(report_error).toHaveBeenCalledTimes(2);
  });

  test.each([401, 403, 409, 429])(
    "a site answering %s is reported, never reads as expired, and the link stays usable",
    async (status) => {
      await hosted_npo();
      const { url } = await (await make_link()).json();
      const token = token_of(url);
      fetch_mock.mockClear();
      fetch_mock.mockResolvedValueOnce(new Response("no", { status }));

      const res = await upload(token);

      expect(res.page.state).toBe("failed");
      expect(report_error).toHaveBeenCalledOnce();
      expect(report_error.mock.calls[0][1]).toMatchObject({ status });
      const reload = await read_photo_page(as_db(t.db), token);
      expect(reload.page.state).toBe("ready");
    }
  );

  test("a site that is too slow may have saved: the link is not released", async () => {
    await hosted_npo();
    const { url } = await (await make_link()).json();
    const token = token_of(url);
    fetch_mock.mockClear();
    fetch_mock.mockRejectedValueOnce(new DOMException("t", "TimeoutError"));

    const res = await upload(token);

    expect(res.status).toBe(500);
    expect(res.page.state).toBe("unknown");
    // another post meanwhile sees a save in flight, not a free link
    const again = await upload(token);
    expect(again.status).toBe(409);
    expect(again.page.state).toBe("unknown");
    expect(fetch_mock).toHaveBeenCalledOnce();
  });

  test("a photo the site finds too large is refused and the link stays usable", async () => {
    await hosted_npo();
    const { url } = await (await make_link()).json();
    const token = token_of(url);
    fetch_mock.mockClear();
    fetch_mock.mockResolvedValueOnce(new Response("big", { status: 413 }));

    const refused = await upload(token);
    expect(refused.status).toBe(413);
    expect(refused.page).toMatchObject({
      state: "ready",
      error: photo_too_large,
    });

    fetch_mock.mockResolvedValueOnce(new Response("ok", { status: 200 }));
    expect((await upload(token)).page.state).toBe("saved");
  });

  test.each([500, 502, 503, 504])(
    "a site answering %s may have saved: reported, the link stays claimed and reads as unknown",
    async (status) => {
      await hosted_npo();
      const { url } = await (await make_link()).json();
      const token = token_of(url);
      fetch_mock.mockClear();
      fetch_mock.mockResolvedValueOnce(new Response("down", { status }));

      const res = await upload(token);

      expect(res.status).toBe(500);
      expect(res.page.state).toBe("unknown");
      expect(report_error).toHaveBeenCalledOnce();
      expect(report_error.mock.calls[0][1]).toMatchObject({ status });
      // a second post meanwhile is not sent on
      expect((await upload(token)).status).toBe(409);
      expect(fetch_mock).toHaveBeenCalledOnce();
    }
  );

  test("the file type message is the classic page's own", async () => {
    await hosted_npo();
    const { url } = await (await make_link()).json();
    fetch_mock.mockClear();
    fetch_mock.mockResolvedValueOnce(new Response("x", { status: 415 }));
    const res = await upload(token_of(url));
    // the constant the classic page's own refusal is built from
    expect(res.page).toMatchObject({ error: PHOTO_TYPE_REFUSED });
  });

  test("routes hosted photo upload over TENANT_INGRESS when bound", async () => {
    await hosted_npo();
    const { url } = await (await make_link()).json();
    const token = token_of(url);
    fetch_mock.mockClear();
    const ingress = {
      fetch: vi.fn(async () => new Response("ok", { status: 200 })),
    };
    (worker_env as Record<string, unknown>).TENANT_INGRESS = ingress;

    const res = await upload(token);

    expect(res.status).toBe(200);
    expect(res.page.state).toBe("saved");
    expect(fetch_mock).not.toHaveBeenCalled();
    expect(ingress.fetch).toHaveBeenCalledOnce();
    const [target, init] = ingress.fetch.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(target).toBe(SITE_UPLOAD);
    expect(target).not.toContain(SITE_TOKEN);
    expect(new Headers(init.headers).get("authorization")).toBe(
      `Bearer ${SITE_TOKEN}`
    );
    expect(init.method).toBe("POST");
  });
});
