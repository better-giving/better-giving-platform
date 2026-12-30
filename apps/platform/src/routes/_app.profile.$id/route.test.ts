import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { seed_npo } from "$/__tests__/fixtures/funds";
import { doc_args } from "$/__tests__/fixtures/route-args";
import { hosted_sites } from "$/pg/schema/hosted-sites";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const report_error = vi.hoisted(() => vi.fn());
vi.mock("$/pg/db", () => ({
  db: new Proxy({} as any, {
    get(_, prop) {
      return (test_db.current!.db as any)[prop];
    },
  }),
}));
vi.mock("@/errors/report", () => ({ report_error }));

const hosting_queries = await import("$/hosting/public");
const { loader } = await import("./route");

const PRIVATE = "private, no-store";

beforeAll(async () => {
  const { create_test_db } = await import("$/pg/test-utils/pglite");
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

const call = (request: Request, url: URL, id = "7") =>
  loader({ params: { id }, request, url } as never) as Promise<Response>;

const result = (r: Response) => [
  r.status,
  r.headers.get("location"),
  r.headers.get("cache-control"),
];

describe("old profile url", () => {
  it("redirects to /org/<id>, keeping the query", async () => {
    const href = "https://x/profile/7?referrer=R1";
    const res = await call(new Request(href), new URL(href));
    expect(result(res)).toEqual([302, "/org/7?referrer=R1", PRIVATE]);
  });

  it("redirects a data request to the same place as the document", async () => {
    // a client navigation arrives raw: `.data` suffix and `_routes` left in
    const raw = new Request(
      "https://x/profile/7.data?referrer=R1&_routes=routes%2F_app.profile.%24id"
    );
    const res = await call(raw, new URL("https://x/profile/7?referrer=R1"));
    expect(result(res)).toEqual([302, "/org/7?referrer=R1", PRIVATE]);
  });

  it("redirects a ready hosted org to its site, published or not, uncached", async () => {
    const db = test_db.current!.db;
    for (const [label, ein, published] of [
      ["prof-hosted-pub", "EIN-PROF-HOSTED-1", true],
      ["prof-hosted-priv", "EIN-PROF-HOSTED-2", false],
    ] as const) {
      const npo = await seed_npo(db, {
        registration_number: ein,
        slug: label,
        published,
      });
      await db.insert(hosted_sites).values({
        npo_id: npo!.id,
        label,
        state: "live",
        ready_at: new Date().toISOString(),
      });

      for (const id of [label, String(npo!.id)]) {
        const args = doc_args(new Request(`https://x/profile/${id}?r=1`));
        const res = await call(args.request, args.url, id);
        expect(result(res)).toEqual([
          302,
          `https://${label}.better.giving`,
          PRIVATE,
        ]);
      }
    }
  });

  it("fails soft to /org and reports when the hosted site lookup errors", async () => {
    const db = test_db.current!.db;
    const npo = await seed_npo(db, {
      registration_number: "EIN-PROF-ERR",
      slug: "prof-err",
      published: true,
    });
    await db.insert(hosted_sites).values({
      npo_id: npo!.id,
      label: "prof-err",
      state: "live",
      ready_at: new Date().toISOString(),
    });
    const down = new Error("site lookup down");
    vi.spyOn(hosting_queries, "hosted_site_of").mockRejectedValueOnce(down);
    report_error.mockClear();

    const args = doc_args(new Request("https://x/profile/prof-err?r=1"));
    const res = await call(args.request, args.url, "prof-err");
    expect(result(res)).toEqual([302, "/org/prof-err?r=1", PRIVATE]);
    expect(report_error).toHaveBeenCalledOnce();
    expect(report_error).toHaveBeenCalledWith(down, { endow_id: npo!.id });
  });

  it("falls through to /org for a pending hosted site", async () => {
    const db = test_db.current!.db;
    const npo = await seed_npo(db, {
      registration_number: "EIN-PROF-PENDING",
      slug: "prof-pending",
      published: true,
    });
    await db.insert(hosted_sites).values({
      npo_id: npo!.id,
      label: "prof-pending",
      state: "live",
      ready_at: null,
    });

    const args = doc_args(new Request("https://x/profile/prof-pending?r=1"));
    const res = await call(args.request, args.url, "prof-pending");
    expect(result(res)).toEqual([302, "/org/prof-pending?r=1", PRIVATE]);
  });

  it("falls through to /org for an inactive org without redirecting to its hosted site", async () => {
    const db = test_db.current!.db;
    const npo = await seed_npo(db, {
      registration_number: "EIN-PROF-INACTIVE",
      slug: "prof-inactive",
      published: true,
      active: false,
    });
    await db.insert(hosted_sites).values({
      npo_id: npo!.id,
      label: "prof-inactive",
      state: "live",
      ready_at: new Date().toISOString(),
    });

    const args = doc_args(new Request("https://x/profile/prof-inactive?r=1"));
    const res = await call(args.request, args.url, "prof-inactive");
    expect(result(res)).toEqual([302, "/org/prof-inactive?r=1", PRIVATE]);
  });

  it("rethrows without reporting when the request aborts during hosted site lookup", async () => {
    const db = test_db.current!.db;
    await seed_npo(db, {
      registration_number: "EIN-PROF-ABORT",
      slug: "prof-abort",
      published: true,
    });
    const controller = new AbortController();
    const reason = new DOMException("aborted", "AbortError");
    vi.spyOn(hosting_queries, "hosted_site_of").mockImplementationOnce(
      async () => {
        controller.abort(reason);
        throw reason;
      }
    );
    report_error.mockClear();

    const args = doc_args(
      new Request("https://x/profile/prof-abort", { signal: controller.signal })
    );
    await expect(call(args.request, args.url, "prof-abort")).rejects.toBe(
      reason
    );
    expect(report_error).not.toHaveBeenCalled();
  });
});
