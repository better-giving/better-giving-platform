import { eq, type SQL } from "drizzle-orm";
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
import { seed_npo } from "$/__tests__/fixtures/funds";
import { wise } from "$/env";
import type { TestDb } from "$/pg/test-utils/pglite";
import {
  seed_hosted_member,
  site_get,
  site_write,
} from "../__tests__/fixtures/partner-dashboard";

const t = vi.hoisted(() => ({ current: null as TestDb | null }));
const enqueue = vi.hoisted(() => vi.fn(async () => {}));
// the private bucket, in memory: what the documents route stores is what the
// applications route then looks for
const docs = vi.hoisted(
  () => new Map<string, { bytes: Blob; type: string | undefined }>()
);
vi.mock("$/pg/db", () => ({
  db: new Proxy({}, { get: (_, p) => Reflect.get(t.current!.db, p) }),
}));
vi.mock("@/errors/report", () => ({
  report_error: vi.fn(),
  report_degraded: vi.fn(),
  report_degraded_null: vi.fn(() => null),
}));
vi.mock("$/kit/queue", () => ({
  enqueue,
  schedule: vi.fn(async () => {}),
}));
vi.mock("$/kit/wise", () => ({ wise: { v2_account: vi.fn() } }));
vi.mock("$/blob-store", async () => {
  const { r2_store } = await import("$/r2-store");
  const bucket = {
    get: async (key: string) => {
      const hit = docs.get(key);
      return hit
        ? { body: hit.bytes.stream(), httpMetadata: { contentType: hit.type } }
        : null;
    },
    put: async (
      key: string,
      value: Blob,
      o?: { httpMetadata?: { contentType?: string } }
    ) => {
      if (docs.has(key)) return null;
      docs.set(key, { bytes: value, type: o?.httpMetadata?.contentType });
      return {};
    },
    delete: async (key: string) => {
      docs.delete(key);
    },
  };
  return r2_store({
    public_bucket: () => bucket,
    private_bucket: () => bucket,
    public_base: () => "https://uploads.test",
  });
});

// pglite is one session, so two applications cannot overlap and the race on
// the cap cannot be run here. what a test can see is whether the nonprofit's
// lock is held when its accounts are counted: this records that, per count
const lock_at_count = vi.hoisted(() => [] as boolean[]);
vi.mock("$/pg/queries/banking", async (orig) => {
  const real = await orig<typeof import("$/pg/queries/banking")>();
  const { sql } = await import("drizzle-orm");
  type Session = {
    execute: (q: SQL) => Promise<{ rows: { n: number }[] }>;
  };
  return {
    ...real,
    npo_bapp_count: async (...args: Parameters<typeof real.npo_bapp_count>) => {
      const [npo_id, tx] = args;
      const res = await (tx as unknown as Session).execute(
        sql`select count(*)::int as n from pg_locks
            where locktype = 'advisory' and granted and pid = pg_backend_pid()
              and ((classid::bigint << 32) | objid::bigint)
                = hashtextextended(${`bank_accounts:npo:${npo_id}`}, 0)`
      );
      lock_at_count.push(res.rows[0]?.n === 1);
      return real.npo_bapp_count(...args);
    },
  };
});

const { create_test_db } = await import("$/pg/test-utils/pglite");
const report = await import("@/errors/report");
const { bank_change_requests, banking_apps } =
  await import("$/pg/schema/banking");
const { hosted_sites } = await import("$/pg/schema/hosted-sites");
const { npos } = await import("$/pg/schema/npo");
const { partner_dashboard_idempotency, partner_members } =
  await import("$/pg/schema/partner");
const { rate_limit_windows } = await import("$/pg/schema/rate-limit");
const banking = await import("./dashboard.banking");
const bank_method = await import("./dashboard.banking.$bank_id");
const make_default = await import("./dashboard.banking.$bank_id.default");
const currencies = await import("./dashboard.banking.currencies");
const requirements = await import("./dashboard.banking.requirements");
const documents = await import("./dashboard.banking.documents");
const applications = await import("./dashboard.banking.applications");

const db = () => t.current!.db;
const NOW = "2026-11-25T10:00:00.000Z";
const IN_72H = "2026-11-28T10:00:00.000Z";
const WISE = wise.api_url!;
const PROFILE = 20000000;

/** wise as the routes reach it: each test sets what a path answers */
type Answer = { status: number; body?: unknown } | "network";
const wise_answers = new Map<string, Answer>();
const wise_fetch = vi.fn(
  async (url: string | URL | Request, _init?: RequestInit) => {
    const path = String(url).replace(WISE, "");
    const key = [...wise_answers.keys()].find((k) => path.endsWith(k));
    const a = key ? wise_answers.get(key)! : { status: 404, body: {} };
    if (a === "network") throw new TypeError("fetch failed");
    return new Response(
      a.body === undefined ? "not json" : JSON.stringify(a.body),
      { status: a.status }
    );
  }
);
/** the calls made to wise: path, method, headers and parsed body */
const wise_calls = () =>
  wise_fetch.mock.calls.map(([url, init]) => ({
    url: String(url),
    method: init?.method,
    headers: init?.headers as Record<string, string>,
    body: init?.body ? JSON.parse(String(init.body)) : undefined,
  }));

beforeAll(async () => {
  t.current = await create_test_db();
}, 30_000);
afterAll(async () => {
  await t.current?.client.close();
});
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
  vi.stubGlobal("fetch", wise_fetch);
  wise_fetch.mockClear();
  wise_answers.clear();
  enqueue.mockClear();
  lock_at_count.length = 0;
  vi.mocked(report.report_error).mockClear();
  vi.mocked(report.report_degraded).mockClear();
  docs.clear();
  for (const tb of [
    rate_limit_windows,
    partner_members,
    hosted_sites,
    partner_dashboard_idempotency,
    bank_change_requests,
    banking_apps,
    npos,
  ])
    await db().delete(tb);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

let seq = 0;
const hosted = async (members?: { email: string; money: boolean }[]) => {
  const npo = (await seed_npo(db(), {
    name: "Bright Path Trust",
    registration_number: `EIN-BANKW-${seq++}`,
  }))!;
  await seed_hosted_member(db(), npo.id, members ? { members } : {});
  return npo.id;
};

const json = async (r: unknown) => {
  const res = r as Response;
  return {
    status: res.status,
    cc: res.headers.get("cache-control"),
    retry_after: res.headers.get("retry-after"),
    body: await res.json(),
  };
};

const PDF = new TextEncoder().encode("%PDF-1.7\n%statement\n");
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0,
]);

const upload = (
  id: number,
  body: Uint8Array | Blob,
  o: { filename?: string | null; type?: string; member?: string | null } = {}
) => {
  const filename =
    o.filename === null ? "" : `?filename=${o.filename ?? "statement.pdf"}`;
  return documents.action(
    site_write(id, `/dashboard/banking/documents${filename}`, {
      method: "POST",
      body,
      member: o.member,
      headers:
        o.type === undefined
          ? { "content-type": "application/pdf" }
          : o.type
            ? { "content-type": o.type }
            : {},
    })
  );
};

/** a stored statement's id, as an integrator gets it */
const uploaded = async (id: number) => {
  const r = await json(await upload(id, PDF));
  expect(r.status).toBe(201);
  return r.body.document_id as string;
};

const DETAILS = {
  legalType: "BUSINESS",
  iban: "DE89370400440532013000",
  address: { country: "DE", city: "Berlin" },
};
const body_for = (document_id: string, over: object = {}) => ({
  type: "iban",
  account_holder_name: "Bright Path Trust",
  currency: "EUR",
  details: DETAILS,
  document_id,
  ...over,
});

const apply = (
  id: number,
  body: unknown,
  o: { idem?: string | null; member?: string | null } = {}
) =>
  applications.action(
    site_write(id, "/dashboard/banking/applications", {
      method: "POST",
      body,
      idem: o.idem === undefined ? "app-1" : o.idem,
      member: o.member,
    })
  );

/** wise takes the recipient and answers it with this id */
const recipient_is = (id: number, account_number?: string) =>
  wise_answers.set("/v1/accounts", {
    status: 200,
    body: {
      id,
      currency: "EUR",
      details: account_number ? { accountNumber: account_number } : {},
    },
  });

const requests_of = (npo_id: number) =>
  db()
    .select()
    .from(bank_change_requests)
    .where(eq(bank_change_requests.npo_id, npo_id));

const bapps_of = (npo_id: number) =>
  db().select().from(banking_apps).where(eq(banking_apps.npo_id, npo_id));

const bapp = (npo_id: number, id: string, status: string) =>
  db()
    .insert(banking_apps)
    .values({
      id,
      npo_id,
      status: status as never,
      bank_summary: `Bank ****${id.slice(-4).padStart(4, "0")}`,
      date_created: "2026-06-01T00:00:00.000Z",
    });

describe("GET /dashboard/banking/currencies", () => {
  test("wise's currency list, read under our token", async () => {
    const id = await hosted();
    wise_answers.set("/v1/currencies", {
      status: 200,
      body: [{ code: "EUR", name: "Euro" }],
    });

    const r = await json(
      await currencies.loader(site_get(id, "/dashboard/banking/currencies"))
    );

    expect(r).toMatchObject({
      status: 200,
      cc: "no-store",
      body: { currencies: [{ code: "EUR", name: "Euro" }] },
    });
    const [call] = wise_calls();
    expect(call!.url).toBe(`${WISE}/v1/currencies`);
    expect(call!.method).toBe("GET");
    expect(call!.headers.authorization).toBe(`Bearer ${wise.api_token}`);
  });

  test("a Wise 5xx, a network failure and an unreadable answer are each a 502", async () => {
    const id = await hosted();
    for (const a of [
      { status: 503, body: {} },
      "network" as const,
      { status: 200 },
    ]) {
      wise_answers.set("/v1/currencies", a);
      const r = await json(
        await currencies.loader(site_get(id, "/dashboard/banking/currencies"))
      );
      expect(r.status).toBe(502);
      expect(r.body.code).toBe("provider_error");
      expect(r.body.detail).toContain("Wise");
    }
    expect(report.report_degraded).toHaveBeenCalledTimes(3);
  });

  test("our token refused is a 502 reported as our error, never the caller's", async () => {
    const id = await hosted();
    wise_answers.set("/v1/currencies", { status: 401, body: {} });

    const r = await json(
      await currencies.loader(site_get(id, "/dashboard/banking/currencies"))
    );

    expect(r.status).toBe(502);
    expect(r.body.code).toBe("provider_error");
    expect(report.report_error).toHaveBeenCalledTimes(1);
  });

  test("a write here does not exist", async () => {
    const id = await hosted();
    const r = await json(
      await currencies.action(
        site_write(id, "/dashboard/banking/currencies", { method: "POST" })
      )
    );
    expect(r.status).toBe(404);
  });
});

describe("/dashboard/banking/requirements", () => {
  const quoted = () => {
    wise_answers.set("/quotes", { status: 200, body: { id: "q-123" } });
    wise_answers.set("/account-requirements", {
      status: 200,
      body: [{ type: "iban", fields: [] }],
    });
  };

  test("GET quotes the page's default amount, then reads the quote's fields", async () => {
    const id = await hosted();
    quoted();

    const r = await json(
      await requirements.loader(
        site_get(id, "/dashboard/banking/requirements?currency=eur")
      )
    );

    expect(r).toMatchObject({
      status: 200,
      cc: "no-store",
      body: { quote_id: "q-123", requirements: [{ type: "iban" }] },
    });
    const [quote, reqs] = wise_calls();
    expect(quote!.url).toBe(`${WISE}/v3/profiles/${PROFILE}/quotes`);
    expect(quote!.body).toEqual({
      sourceCurrency: "USD",
      targetCurrency: "EUR",
      sourceAmount: 1000,
    });
    expect(reqs!.url).toBe(`${WISE}/v1/quotes/q-123/account-requirements`);
    expect(reqs!.method).toBe("GET");
    expect(reqs!.headers["accept-minor-version"]).toBe("1");
  });

  test("GET prices the quote at amount_minor when given", async () => {
    const id = await hosted();
    quoted();

    await requirements.loader(
      site_get(
        id,
        "/dashboard/banking/requirements?currency=GBP&amount_minor=250000"
      )
    );

    expect(wise_calls()[0]!.body.sourceAmount).toBe(2500);
  });

  test("GET with a bad currency or amount is a 400 naming it, and calls no one", async () => {
    const id = await hosted();
    for (const [q, path] of [
      ["", "currency"],
      ["currency=EURO", "currency"],
      ["currency=EUR&amount_minor=0", "amount_minor"],
      ["currency=EUR&amount_minor=12.5", "amount_minor"],
    ] as const) {
      const r = await json(
        await requirements.loader(
          site_get(id, `/dashboard/banking/requirements?${q}`)
        )
      );
      expect(r.status, q).toBe(400);
      expect(r.body.code).toBe("invalid_request");
      expect(r.body.errors[0].path).toBe(path);
    }
    expect(wise_fetch).not.toHaveBeenCalled();
  });

  const refresh = (id: number, body: unknown) =>
    requirements.action(
      site_write(id, "/dashboard/banking/requirements", {
        method: "POST",
        body,
      })
    );
  const RECIPIENT = {
    type: "iban",
    account_holder_name: "  Bright Path Trust ",
    currency: "eur",
    details: { legalType: "BUSINESS" },
  };

  test("POST sends the answers so far as our recipient and relays the fields", async () => {
    const id = await hosted();
    quoted();

    const r = await json(
      await refresh(id, { quote_id: "q-123", recipient: RECIPIENT })
    );

    expect(r).toMatchObject({
      status: 200,
      cc: "no-store",
      body: { quote_id: "q-123", requirements: [{ type: "iban" }] },
    });
    const [call] = wise_calls();
    expect(call!.url).toBe(`${WISE}/v1/quotes/q-123/account-requirements`);
    expect(call!.method).toBe("POST");
    expect(call!.headers["accept-minor-version"]).toBe("1");
    expect(call!.body).toEqual({
      accountHolderName: "Bright Path Trust",
      currency: "EUR",
      ownedByCustomer: false,
      profile: PROFILE,
      type: "iban",
      details: { legalType: "BUSINESS" },
    });
  });

  test("POST refuses a quote id that could leave its path, and unknown fields", async () => {
    const id = await hosted();
    for (const body of [
      { quote_id: "../accounts", recipient: RECIPIENT },
      { quote_id: "q-123?x=1", recipient: RECIPIENT },
      { quote_id: "q-123", recipient: { ...RECIPIENT, profile: 1 } },
      { quote_id: "q-123", recipient: RECIPIENT, extra: 1 },
    ]) {
      const r = await json(await refresh(id, body));
      expect(r.status).toBe(400);
      expect(r.body.code).toBe("invalid_request");
    }
    expect(wise_fetch).not.toHaveBeenCalled();
  });

  test("GET with a currency Wise won't quote is a 422 naming Wise's field, and reads no fields", async () => {
    const id = await hosted();
    wise_answers.set("/quotes", {
      status: 400,
      body: {
        errors: [
          {
            code: "error.route.not.supported",
            path: "targetCurrency",
            message: "This route is not supported",
          },
        ],
      },
    });

    const r = await json(
      await requirements.loader(
        site_get(id, "/dashboard/banking/requirements?currency=XYZ")
      )
    );

    expect(r.status).toBe(422);
    expect(r.body.code).toBe("unprocessable");
    expect(r.body.detail).toBe(
      "This request wasn't accepted. Check the currency and bank details, then try again."
    );
    expect(r.body.errors).toEqual([
      { path: "targetCurrency", message: "This route is not supported" },
    ]);
    expect(wise_calls()).toHaveLength(1);
  });

  test("a Wise 422 is a 422 unprocessable carrying Wise's field errors", async () => {
    const id = await hosted();
    wise_answers.set("/account-requirements", {
      status: 422,
      body: {
        errors: [
          {
            code: "NOT_VALID",
            path: "iban",
            message: "Please specify a valid IBAN",
          },
        ],
      },
    });

    const r = await json(
      await refresh(id, { quote_id: "q-123", recipient: RECIPIENT })
    );

    expect(r.status).toBe(422);
    expect(r.body.code).toBe("unprocessable");
    expect(r.body.errors).toEqual([
      { path: "iban", message: "Please specify a valid IBAN" },
    ]);
  });

  test("another method does not exist", async () => {
    const id = await hosted();
    const r = await json(
      await requirements.action(
        site_write(id, "/dashboard/banking/requirements", {
          method: "PUT",
          body: {},
        })
      )
    );
    expect(r.status).toBe(404);
  });
});

describe("POST /dashboard/banking/documents", () => {
  test("a pdf is kept privately in the nonprofit's own folder, named by us", async () => {
    const id = await hosted();

    const r = await json(
      await upload(id, PDF, { filename: "../../etc/My Statement.pdf" })
    );

    expect(r.status).toBe(201);
    expect(r.cc).toBe("no-store");
    expect(r.body.document_id).toMatch(/^[0-9a-f-]{36}-[0-9a-f]{16}\.pdf$/);
    expect([...docs.keys()]).toEqual([
      `docs/partner-npo-${id}/${r.body.document_id}`,
    ]);
    expect(docs.values().next().value!.type).toBe("application/pdf");
    // the caller's name reaches neither the key nor the answer
    expect(JSON.stringify([...docs.keys(), r.body])).not.toContain("Statement");
  });

  test("an untyped upload is judged by its name, then by its bytes", async () => {
    const id = await hosted();

    const png = await json(
      await upload(id, PNG, {
        filename: "scan.png",
        type: "application/octet-stream",
      })
    );
    expect(png.status).toBe(201);
    expect(png.body.document_id).toMatch(/\.png$/);

    const none = await json(
      await upload(id, PNG, { filename: "scan.png", type: "" })
    );
    expect(none.status).toBe(201);
  });

  test("a type that is not a document is a 415", async () => {
    const id = await hosted();
    for (const [type, filename, bytes] of [
      ["text/plain", "statement.txt", PDF],
      ["image/svg+xml", "statement.svg", new TextEncoder().encode("<svg/>")],
      ["application/octet-stream", "statement.docx", PDF],
    ] as const) {
      const r = await json(await upload(id, bytes, { type, filename }));
      expect(r.status, type).toBe(415);
      expect(r.body.code).toBe("invalid_request");
      expect(r.body.detail).toBe("Upload a PDF, JPEG, PNG or WebP file.");
    }
    expect(docs.size).toBe(0);
  });

  test("bytes that are not the declared type are a 415", async () => {
    const id = await hosted();

    const r = await json(await upload(id, PNG, { type: "application/pdf" }));

    expect(r.status).toBe(415);
    expect(r.body.detail).toBe("The file's content does not match its type.");
    expect(docs.size).toBe(0);
  });

  test("a file over 4 MB is a 413", async () => {
    const id = await hosted();
    const big = new Uint8Array(4 * 1024 * 1024 + 1);
    big.set(PDF);

    const r = await json(await upload(id, big));

    expect(r.status).toBe(413);
    expect(r.body.code).toBe("invalid_request");
    expect(r.body.detail).toBe("The file is over 4 MB. Upload a smaller one.");
    expect(docs.size).toBe(0);
  });

  test("a declared size over 4 MB is a 413 before the body is read", async () => {
    const id = await hosted();

    const r = await json(
      await documents.action(
        site_write(id, "/dashboard/banking/documents?filename=statement.pdf", {
          method: "POST",
          body: PDF,
          headers: {
            "content-type": "application/pdf",
            "content-length": String(4 * 1024 * 1024 + 1),
          },
        })
      )
    );

    expect(r.status).toBe(413);
    expect(r.body.detail).toBe("The file is over 4 MB. Upload a smaller one.");
    expect(docs.size).toBe(0);
  });

  test("a body with no length is cut off at 4 MB: a 413, nothing stored, and the rest never read", async () => {
    const id = await hosted();
    // 64 chunks of 1 MB, the first opening as a pdf. each pull is a chunk the
    // route asked for; cancel is the route letting the rest go
    const seen = { pulls: 0, cancelled: false };
    const MB = 1024 * 1024;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        if (seen.pulls === 64) return c.close();
        const chunk = new Uint8Array(MB);
        if (seen.pulls === 0) chunk.set(PDF);
        seen.pulls++;
        c.enqueue(chunk);
      },
      cancel() {
        seen.cancelled = true;
      },
    });
    const args = site_write(
      id,
      "/dashboard/banking/documents?filename=statement.pdf",
      { method: "POST", headers: { "content-type": "application/pdf" } }
    ) as { request: Request; context: unknown; params: unknown };
    const request = new Request(args.request.url, {
      method: "POST",
      headers: args.request.headers,
      body,
      duplex: "half",
    } as RequestInit);
    expect(request.headers.get("content-length")).toBeNull();

    const r = await json(
      await documents.action({ ...args, request } as Parameters<
        typeof documents.action
      >[0])
    );

    expect(r.status).toBe(413);
    expect(r.body.code).toBe("invalid_request");
    expect(r.body.detail).toBe("The file is over 4 MB. Upload a smaller one.");
    expect(docs.size).toBe(0);
    // five chunks pass 4 MB; the stream may have queued one more ahead
    expect(seen.pulls).toBeLessThanOrEqual(6);
    expect(seen.cancelled).toBe(true);
  });

  test("no filename is a 400 naming it", async () => {
    const id = await hosted();
    for (const filename of [null, "", "..."]) {
      const r = await json(await upload(id, PDF, { filename }));
      expect(r.status).toBe(400);
      expect(r.body.errors[0].path).toBe("filename");
    }
  });

  test("a read or another method does not exist", async () => {
    const id = await hosted();
    const get = await json(
      await documents.loader(site_get(id, "/dashboard/banking/documents"))
    );
    expect(get.status).toBe(404);
    const put = await json(
      await documents.action(
        site_write(id, "/dashboard/banking/documents?filename=a.pdf", {
          method: "PUT",
          body: PDF,
        })
      )
    );
    expect(put.status).toBe(404);
  });
});

describe("POST /dashboard/banking/applications", () => {
  test("wise records the recipient, and a request waits 72 hours for the member: nothing is filed, the member's link is queued", async () => {
    const id = await hosted();
    const doc = await uploaded(id);
    recipient_is(4242, "000123456789");

    const r = await json(await apply(id, body_for(doc)));

    expect(r.status).toBe(201);
    expect(r.cc).toBe("no-store");
    expect(r.body).toEqual({
      application: {
        id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        summary: "EUR account ending in 6789",
        status: "awaiting_confirmation",
        created_at: NOW,
        expires_at: IN_72H,
        requested_by_me: true,
      },
    });

    const [call] = wise_calls();
    expect(call!.url).toBe(`${WISE}/v1/accounts`);
    expect(call!.method).toBe("POST");
    expect(call!.body).toEqual({
      accountHolderName: "Bright Path Trust",
      currency: "EUR",
      ownedByCustomer: false,
      profile: PROFILE,
      type: "iban",
      details: DETAILS,
    });

    const rows = await requests_of(id);
    expect(rows).toEqual([
      {
        id: r.body.application.id,
        npo_id: id,
        wise_recipient_id: "4242",
        bank_summary: "EUR account ending in 6789",
        bank_statement_url: `r2://private/docs/partner-npo-${id}/${doc}`,
        requested_by: "pat@example.org",
        created_at: NOW,
        expires_at: IN_72H,
        confirmed_at: null,
        token_hash: null,
        token_sent_at: null,
      },
    ]);
    expect(await bapps_of(id)).toHaveLength(0);
    // the link is minted when the queue sends it, so no token rides along
    expect(enqueue).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        id: "bank-request-confirm",
        payload: { id: r.body.application.id },
      })
    );

    // the banking read lists it, and leaves the statement and the asker out
    const read = await json(
      await banking.loader(site_get(id, "/dashboard/banking"))
    );
    expect(read.body.pending_applications).toEqual([r.body.application]);
    expect(read.body.methods).toEqual([]);
    expect(read.body.bank_in_review).toBe(false);
  });

  test("the banking read lists only open requests, newest first", async () => {
    const id = await hosted();
    const other = await hosted();
    const doc = await uploaded(id);
    const request = (
      wise_recipient_id: string,
      o: {
        created_at: string;
        expires_at: string;
        confirmed_at?: string;
        npo_id?: number;
      }
    ) =>
      db()
        .insert(bank_change_requests)
        .values({
          npo_id: id,
          wise_recipient_id,
          bank_summary: "EUR account",
          bank_statement_url: "r2://private/x",
          requested_by: "pat@example.org",
          ...o,
        });
    await request("701", {
      created_at: "2026-11-20T10:00:00.000Z",
      expires_at: "2026-11-23T10:00:00.000Z",
    });
    await request("702", {
      created_at: "2026-11-24T10:00:00.000Z",
      expires_at: "2026-11-27T10:00:00.000Z",
      confirmed_at: "2026-11-24T11:00:00.000Z",
    });
    // open, but another nonprofit's
    await request("703", {
      npo_id: other,
      created_at: NOW,
      expires_at: IN_72H,
    });
    recipient_is(4242);
    const older = await json(await apply(id, body_for(doc), { idem: "a" }));
    vi.setSystemTime(new Date("2026-11-25T10:01:00.000Z"));
    recipient_is(4243);
    const newer = await json(await apply(id, body_for(doc), { idem: "b" }));

    const read = await json(
      await banking.loader(site_get(id, "/dashboard/banking"))
    );

    expect(read.body.pending_applications).toEqual([
      newer.body.application,
      older.body.application,
    ]);
  });

  test("each money member is told which requests are theirs, and never who asked for the others", async () => {
    const id = await hosted([
      { email: "pat@example.org", money: true },
      { email: "sam@example.org", money: true },
    ]);
    const doc = await uploaded(id);
    recipient_is(4242);
    const pats = await json(await apply(id, body_for(doc), { idem: "a" }));
    recipient_is(4243);
    const sams = await json(
      await apply(id, body_for(doc), { idem: "b", member: "sam@example.org" })
    );
    expect(sams.body.application.requested_by_me).toBe(true);

    const read = async (member: string) =>
      json(
        await banking.loader(site_get(id, "/dashboard/banking", { member }))
      );
    const as_pat = await read("pat@example.org");
    const as_sam = await read("SAM@example.org");

    const mine = (b: {
      pending_applications: { id: string; requested_by_me: boolean }[];
    }) =>
      Object.fromEntries(
        b.pending_applications.map((a) => [a.id, a.requested_by_me])
      );
    const [p, s] = [pats.body.application.id, sams.body.application.id];
    expect(mine(as_pat.body)).toEqual({ [p]: true, [s]: false });
    expect(mine(as_sam.body)).toEqual({ [p]: false, [s]: true });
    expect(JSON.stringify(as_sam.body)).not.toContain("pat@");
    expect(JSON.stringify(as_pat.body)).not.toContain("sam@");
  });

  test("a recipient wise names no account number is summed up by currency", async () => {
    const id = await hosted();
    const doc = await uploaded(id);
    recipient_is(4243);

    const r = await json(await apply(id, body_for(doc)));

    expect(r.body.application.summary).toBe("EUR account");
  });

  test("a replay answers 200 with the first answer and asks wise nothing again, whatever the key order", async () => {
    const id = await hosted();
    const doc = await uploaded(id);
    recipient_is(4242, "000123456789");

    const first = await json(await apply(id, body_for(doc)));
    const reordered = {
      document_id: doc,
      details: {
        address: { city: "Berlin", country: "DE" },
        iban: DETAILS.iban,
        legalType: "BUSINESS",
      },
      currency: "EUR",
      account_holder_name: "Bright Path Trust",
      type: "iban",
    };
    const again = await json(await apply(id, reordered));

    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    expect(again.body).toEqual(first.body);
    expect(wise_fetch).toHaveBeenCalledTimes(1);
    expect(await requests_of(id)).toHaveLength(1);
    // the replay asks for the link again: the queue's dedupe and the sender's
    // hold-off keep it to one email
    const asked = expect.objectContaining({
      id: "bank-request-confirm",
      payload: { id: first.body.application.id },
    });
    expect(enqueue.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
      asked,
      asked,
    ]);
  });

  test("a queue that refuses the link is reported, and the request still stands", async () => {
    const id = await hosted();
    const doc = await uploaded(id);
    recipient_is(4242);
    enqueue.mockRejectedValueOnce(new Error("queue down"));

    const r = await json(await apply(id, body_for(doc)));

    expect(r.status).toBe(201);
    expect(await requests_of(id)).toHaveLength(1);
    expect(report.report_error).toHaveBeenCalledWith(expect.any(Error), {
      during: "bank request confirm enqueue",
    });
  });

  test("the same key with another body is a conflict", async () => {
    const id = await hosted();
    const doc = await uploaded(id);
    recipient_is(4242);

    await apply(id, body_for(doc));
    const r = await json(
      await apply(id, body_for(doc, { account_holder_name: "Someone Else" }))
    );

    expect(r.status).toBe(409);
    expect(r.body.code).toBe("idempotency_conflict");
    expect(wise_fetch).toHaveBeenCalledTimes(1);
  });

  test("the same key and body from another member is a conflict, never the first member's answer", async () => {
    const id = await hosted([
      { email: "pat@example.org", money: true },
      { email: "sam@example.org", money: true },
    ]);
    const doc = await uploaded(id);
    recipient_is(4242);

    await apply(id, body_for(doc), { idem: "a" });
    const r = await json(
      await apply(id, body_for(doc), { idem: "a", member: "sam@example.org" })
    );

    expect(r.status).toBe(409);
    expect(r.body.code).toBe("idempotency_conflict");
    expect(wise_fetch).toHaveBeenCalledTimes(1);
  });

  test("no Idempotency-Key is a 400 naming the header", async () => {
    const id = await hosted();
    const doc = await uploaded(id);

    const r = await json(await apply(id, body_for(doc), { idem: null }));

    expect(r.status).toBe(400);
    expect(r.body.errors[0].path).toBe("Idempotency-Key");
    expect(wise_fetch).not.toHaveBeenCalled();
  });

  test("a malformed body is a 400 and asks wise nothing", async () => {
    const id = await hosted();
    const doc = await uploaded(id);
    for (const body of [
      body_for(doc, { extra: 1 }),
      body_for(doc, { currency: "EURO" }),
      body_for(doc, { type: "iban/../x" }),
      body_for(doc, { account_holder_name: "   " }),
      body_for(doc, { details: { note: "x".repeat(10_001) } }),
      { ...body_for(doc), details: undefined },
    ]) {
      const r = await json(await apply(id, body));
      expect(r.status).toBe(400);
      expect(r.body.code).toBe("invalid_request");
    }
    expect(wise_fetch).not.toHaveBeenCalled();
  });

  test("a document id we never issued, or another nonprofit's, is refused before wise", async () => {
    const id = await hosted();
    const other = await hosted();
    const theirs = await uploaded(other);
    const mine = await uploaded(id);
    const never = mine.replace(/^[0-9a-f]{8}/, "00000000");

    let n = 0;
    for (const document_id of [
      never,
      theirs,
      "../partner-npo-1/x.pdf",
      `${mine}/`,
    ]) {
      const r = await json(
        await apply(id, body_for(document_id), { idem: `doc-${n++}` })
      );
      expect(r.status, document_id).toBe(422);
      expect(r.body.code).toBe("unprocessable");
      expect(r.body.errors).toEqual([
        { path: "document_id", message: "is not valid" },
      ]);
    }
    expect(wise_fetch).not.toHaveBeenCalled();
    expect(await requests_of(id)).toHaveLength(0);
  });

  test("ten accounts, counting the open requests, is the page's cap, checked before wise", async () => {
    const id = await hosted();
    for (let i = 1; i <= 9; i++) await bapp(id, `9000${i}`, "approved");
    await db().insert(bank_change_requests).values({
      npo_id: id,
      wise_recipient_id: "777",
      bank_summary: "EUR account",
      bank_statement_url: "r2://private/x",
      requested_by: "pat@example.org",
      created_at: NOW,
      expires_at: IN_72H,
    });
    const doc = await uploaded(id);

    const r = await json(await apply(id, body_for(doc)));

    expect(r.status).toBe(422);
    expect(r.body.code).toBe("unprocessable");
    expect(r.body.detail).toBe("You can have up to 10 bank accounts.");
    expect(wise_fetch).not.toHaveBeenCalled();
  });

  test("two applications at nine under different keys: one is taken, the other is the cap's 422, counted under the nonprofit's lock", async () => {
    const id = await hosted();
    for (let i = 1; i <= 9; i++) await bapp(id, `9000${i}`, "approved");
    const [doc_a, doc_b] = [await uploaded(id), await uploaded(id)];
    recipient_is(4242);

    const rs = await Promise.all([
      apply(id, body_for(doc_a!), { idem: "app-a" }).then(json),
      apply(id, body_for(doc_b!), { idem: "app-b" }).then(json),
    ]);

    expect(rs.map((r) => r.status).sort()).toEqual([201, 422]);
    expect(rs.find((r) => r.status === 422)?.body.detail).toBe(
      "You can have up to 10 bank accounts."
    );
    expect(await requests_of(id)).toHaveLength(1);
    expect(wise_fetch).toHaveBeenCalledTimes(1);
    // each count ran while its transaction held this nonprofit's lock, so on
    // a server the second waits for the first to commit before it counts
    expect(lock_at_count).toEqual([true, true]);
  });

  test("a lapsed request no longer counts toward the cap", async () => {
    const id = await hosted();
    for (let i = 1; i <= 9; i++) await bapp(id, `9000${i}`, "approved");
    await db().insert(bank_change_requests).values({
      npo_id: id,
      wise_recipient_id: "777",
      bank_summary: "EUR account",
      bank_statement_url: "r2://private/x",
      requested_by: "pat@example.org",
      created_at: "2026-11-20T10:00:00.000Z",
      expires_at: "2026-11-23T10:00:00.000Z",
    });
    // another nonprofit's open request takes none of this one's room
    await db()
      .insert(bank_change_requests)
      .values({
        npo_id: await hosted(),
        wise_recipient_id: "888",
        bank_summary: "EUR account",
        bank_statement_url: "r2://private/x",
        requested_by: "pat@example.org",
        created_at: NOW,
        expires_at: IN_72H,
      });
    const doc = await uploaded(id);
    recipient_is(4242);

    const r = await json(await apply(id, body_for(doc)));

    expect(r.status).toBe(201);
  });

  test("an account already filed is refused in the page's words, and nothing is written", async () => {
    const id = await hosted();
    const other = await hosted();
    await bapp(other, "5001", "approved");
    await bapp(id, "5002", "rejected");
    await bapp(id, "5003", "approved");
    await bapp(id, "5004", "under-review");
    const doc = await uploaded(id);

    for (const [recipient, detail] of [
      [5001, "This bank account is already registered to another nonprofit"],
      [
        5002,
        "This bank account was rejected. Contact support, or use different account details.",
      ],
      [5003, "This bank account is already on file"],
      // the page's retry case; a request would ask to file it twice
      [5004, "This bank account is already on file"],
    ] as const) {
      recipient_is(recipient);
      const r = await json(
        await apply(id, body_for(doc), { idem: `filed-${recipient}` })
      );
      expect(r.status, String(recipient)).toBe(422);
      expect(r.body.code).toBe("unprocessable");
      expect(r.body.detail).toBe(detail);
    }
    expect(await requests_of(id)).toHaveLength(0);
  });

  test("an open request for the same account is refused; one lapsed at its expiry is replaced", async () => {
    const id = await hosted();
    const doc = await uploaded(id);
    recipient_is(4242);

    const first = await json(await apply(id, body_for(doc), { idem: "a" }));
    expect(first.status).toBe(201);
    const twice = await json(await apply(id, body_for(doc), { idem: "b" }));
    expect(twice.status).toBe(422);
    expect(twice.body.detail).toBe(
      "A request for this bank account is already waiting for confirmation."
    );

    vi.setSystemTime(new Date(IN_72H));
    const lapsed = await json(
      await banking.loader(site_get(id, "/dashboard/banking"))
    );
    expect(lapsed.body.pending_applications).toEqual([]);
    const later = await json(await apply(id, body_for(doc), { idem: "c" }));
    expect(later.status).toBe(201);
    expect(later.body.application.id).not.toBe(first.body.application.id);
    const rows = await requests_of(id);
    expect(rows.map((x) => x.id)).toEqual([later.body.application.id]);
    const read = await json(
      await banking.loader(site_get(id, "/dashboard/banking"))
    );
    expect(read.body.pending_applications).toEqual([later.body.application]);
  });

  test("a Wise 422 is a 422 with Wise's field errors, writes nothing and frees the key", async () => {
    const id = await hosted();
    const doc = await uploaded(id);
    wise_answers.set("/v1/accounts", {
      status: 422,
      body: {
        errors: [
          { code: "NOT_VALID", path: "iban", message: "Invalid IBAN" },
          { code: "NOT_VALID", message: 7 },
        ],
      },
    });

    const r = await json(await apply(id, body_for(doc)));

    expect(r.status).toBe(422);
    expect(r.body.code).toBe("unprocessable");
    expect(r.body.detail).toBe(
      "These bank details weren't accepted. Fix the listed fields and try again."
    );
    expect(r.body.errors).toEqual([{ path: "iban", message: "Invalid IBAN" }]);
    expect(await requests_of(id)).toHaveLength(0);

    // the refusal held no claim: the same key runs once the details are fixed
    recipient_is(4242);
    const fixed = await json(await apply(id, body_for(doc)));
    expect(fixed.status).toBe(201);
  });

  test("a Wise 5xx is a 502 provider_error, writes nothing and holds the key for the retry", async () => {
    const id = await hosted();
    const doc = await uploaded(id);
    wise_answers.set("/v1/accounts", { status: 500, body: {} });

    const r = await json(await apply(id, body_for(doc)));

    expect(r.status).toBe(502);
    expect(r.body.code).toBe("provider_error");
    expect(await requests_of(id)).toHaveLength(0);
    expect(report.report_degraded).toHaveBeenCalledTimes(1);

    recipient_is(4242);
    const soon = await json(await apply(id, body_for(doc)));
    expect(soon.status).toBe(409);
    expect(soon.retry_after).toBe("5");
    expect(soon.body.detail).toBe(
      "A request with this Idempotency-Key is still running. Retry the same request, with the same Idempotency-Key and the same body, after a few seconds."
    );
    expect(wise_fetch).toHaveBeenCalledTimes(1);
  });

  test("a read or another method does not exist", async () => {
    const id = await hosted();
    const get = await json(
      await applications.loader(site_get(id, "/dashboard/banking/applications"))
    );
    expect(get.status).toBe(404);
    const put = await json(
      await applications.action(
        site_write(id, "/dashboard/banking/applications", {
          method: "PUT",
          body: {},
          idem: "x",
        })
      )
    );
    expect(put.status).toBe(404);
  });
});

describe("POST /dashboard/banking/{bank_id}/default", () => {
  const set_default = (id: number, bank_id: string) =>
    make_default.action(
      site_write(id, `/dashboard/banking/${bank_id}/default`, {
        method: "POST",
        params: { bank_id },
      })
    );

  test("an approved account takes the default, the old one steps down, and the change is announced", async () => {
    const id = await hosted();
    await bapp(id, "301", "default");
    await bapp(id, "302", "approved");

    const r = await json(await set_default(id, "302"));

    expect(r.status).toBe(200);
    expect(r.cc).toBe("no-store");
    expect(r.body.method).toMatchObject({
      id: "302",
      status: "default",
      updated_at: NOW,
    });
    const rows = await bapps_of(id);
    expect(Object.fromEntries(rows.map((x) => [x.id, x.status]))).toEqual({
      "301": "approved",
      "302": "default",
    });
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "banking-default",
        payload: {
          npo_id: id,
          bank_id: "302",
          bank_summary: "Bank ****0302",
          changed_at: NOW,
        },
      })
    );
  });

  test("the default already answers the same and announces nothing", async () => {
    const id = await hosted();
    await bapp(id, "301", "default");

    const r = await json(await set_default(id, "301"));

    expect(r.status).toBe(200);
    expect(r.body.method.status).toBe("default");
    expect(enqueue).not.toHaveBeenCalled();
  });

  test("an account not approved is refused in the page's words", async () => {
    const id = await hosted();
    for (const [bank, status] of [
      ["303", "under-review"],
      ["304", "rejected"],
    ]) {
      await bapp(id, bank!, status!);
      const r = await json(await set_default(id, bank!));
      expect(r.status).toBe(422);
      expect(r.body.code).toBe("unprocessable");
      expect(r.body.detail).toBe(
        "Only an approved payout method can be set as default"
      );
    }
    expect(enqueue).not.toHaveBeenCalled();
  });

  test("another nonprofit's account, a missing one and a bad id are 404", async () => {
    const id = await hosted();
    const other = await hosted();
    await bapp(other, "305", "approved");

    for (const bank of ["305", "999", "abc"]) {
      const r = await json(await set_default(id, bank));
      expect(r.status, bank).toBe(404);
      expect(r.body.code).toBe("not_found");
    }
    expect((await bapps_of(other))[0]!.status).toBe("approved");
  });

  test("a read or another method does not exist", async () => {
    const id = await hosted();
    await bapp(id, "306", "approved");
    const get = await json(
      await make_default.loader(
        site_get(id, "/dashboard/banking/306/default", {
          params: { bank_id: "306" },
        })
      )
    );
    expect(get.status).toBe(404);
    const del = await json(
      await make_default.action(
        site_write(id, "/dashboard/banking/306/default", {
          method: "DELETE",
          params: { bank_id: "306" },
        })
      )
    );
    expect(del.status).toBe(404);
    expect((await bapps_of(id))[0]!.status).toBe("approved");
  });
});

describe("DELETE /dashboard/banking/{bank_id}", () => {
  const remove = (id: number, bank_id: string) =>
    bank_method.action(
      site_write(id, `/dashboard/banking/${bank_id}`, {
        method: "DELETE",
        params: { bank_id },
      })
    );

  test("an account that is not the default goes, and the removal is announced", async () => {
    const id = await hosted();
    await bapp(id, "401", "default");
    await bapp(id, "402", "approved");

    const r = await json(await remove(id, "402"));

    expect(r).toMatchObject({
      status: 200,
      cc: "no-store",
      body: { deleted: true },
    });
    expect((await bapps_of(id)).map((x) => x.id)).toEqual(["401"]);
    expect(enqueue).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        id: "banking-deleted",
        payload: {
          npo_id: id,
          bank_id: "402",
          bank_summary: "Bank ****0402",
          changed_at: NOW,
        },
      })
    );
  });

  test("a queue that refuses the notice is reported, and the account is still answered deleted", async () => {
    const id = await hosted();
    await bapp(id, "402", "approved");
    enqueue.mockRejectedValueOnce(new Error("queue down"));

    const r = await json(await remove(id, "402"));

    expect(r).toMatchObject({ status: 200, body: { deleted: true } });
    expect(await bapps_of(id)).toHaveLength(0);
    expect(report.report_error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: "queue down" }),
      { during: "banking deleted enqueue" }
    );
  });

  test("the default stays while an approved one could take its place, and nothing is announced", async () => {
    const id = await hosted();
    await bapp(id, "401", "default");
    await bapp(id, "402", "approved");

    const r = await json(await remove(id, "401"));

    expect(r.status).toBe(422);
    expect(r.body.code).toBe("unprocessable");
    expect(r.body.detail).toBe(
      "Kindly set another payout method as default before deleting"
    );
    expect(await bapps_of(id)).toHaveLength(2);
    expect(enqueue).not.toHaveBeenCalled();
  });

  test("the default with none to take its place goes, as on the page", async () => {
    const id = await hosted();
    await bapp(id, "401", "default");

    const r = await json(await remove(id, "401"));

    expect(r.status).toBe(200);
    expect(await bapps_of(id)).toHaveLength(0);
  });

  test("another nonprofit's account, a missing one and a bad id are 404, and nothing goes or is announced", async () => {
    const id = await hosted();
    const other = await hosted();
    await bapp(other, "403", "approved");

    for (const bank of ["403", "999", "abc"]) {
      const r = await json(await remove(id, bank));
      expect(r.status, bank).toBe(404);
      expect(r.body.code).toBe("not_found");
    }
    expect(await bapps_of(other)).toHaveLength(1);
    expect(enqueue).not.toHaveBeenCalled();
  });
});

describe("the member gate on the banking routes", () => {
  /** each write once, well formed, so only the gate can refuse it */
  const writes = (id: number, member: string | null | undefined) => [
    () =>
      requirements.action(
        site_write(id, "/dashboard/banking/requirements", {
          method: "POST",
          member,
          body: {
            quote_id: "q-1",
            recipient: {
              type: "iban",
              account_holder_name: "A",
              currency: "EUR",
              details: {},
            },
          },
        })
      ),
    () => upload(id, PDF, { member }),
    () =>
      apply(
        id,
        body_for("00000000-0000-0000-0000-000000000000-0000000000000000.pdf"),
        { member }
      ),
    () =>
      make_default.action(
        site_write(id, "/dashboard/banking/501/default", {
          method: "POST",
          member,
          params: { bank_id: "501" },
        })
      ),
    () =>
      bank_method.action(
        site_write(id, "/dashboard/banking/501", {
          method: "DELETE",
          member,
          params: { bank_id: "501" },
        })
      ),
  ];

  const reads = (id: number, member: string | null | undefined) => [
    () =>
      currencies.loader(
        site_get(id, "/dashboard/banking/currencies", { member })
      ),
    () =>
      requirements.loader(
        site_get(id, "/dashboard/banking/requirements?currency=EUR", {
          member,
        })
      ),
  ];

  test("a member without money access is forbidden everywhere, and nothing moves", async () => {
    const id = await hosted([{ email: "pat@example.org", money: false }]);
    await bapp(id, "501", "approved");

    for (const call of [...reads(id, undefined), ...writes(id, undefined)]) {
      const r = await json(await call());
      expect(r.status).toBe(403);
      expect(r.body.code).toBe("member_forbidden");
    }
    expect(wise_fetch).not.toHaveBeenCalled();
    expect(docs.size).toBe(0);
    expect(await bapps_of(id)).toHaveLength(1);
    expect(enqueue).not.toHaveBeenCalled();
  });

  test("no member header is a 400 naming it", async () => {
    const id = await hosted();
    await bapp(id, "501", "approved");

    for (const call of [...reads(id, null), ...writes(id, null)]) {
      const r = await json(await call());
      expect(r.status).toBe(400);
      expect(r.body.errors[0].path).toBe("Better-Giving-Member");
    }
    expect(wise_fetch).not.toHaveBeenCalled();
  });

  test("a nonprofit with no hosted site has no valid key", async () => {
    const npo = (await seed_npo(db(), { registration_number: "EIN-NOSITE" }))!;
    await bapp(npo.id, "501", "approved");

    for (const call of [
      ...reads(npo.id, undefined),
      ...writes(npo.id, undefined),
    ]) {
      const r = await json(await call());
      expect(r.status).toBe(401);
      expect(r.body.code).toBe("key_invalid");
    }
    expect(wise_fetch).not.toHaveBeenCalled();
    expect(await bapps_of(npo.id)).toHaveLength(1);
  });
});
