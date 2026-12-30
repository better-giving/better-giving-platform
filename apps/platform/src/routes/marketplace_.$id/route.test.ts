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

import { loader as program_loader } from "../marketplace_.$id_.program.$program_id/route";
import { loader } from "./route";

const hosting_queries = await import("$/hosting/public");

beforeAll(async () => {
  const { create_test_db } = await import("$/pg/test-utils/pglite");
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

const location = (r: Response) => [
  r.status,
  r.headers.get("location"),
  r.headers.get("cache-control"),
];
const MOVED = "public, max-age=3600, s-maxage=86400";
const PRIVATE = "private, no-store";
const call = (fn: unknown, path: string, params: object) =>
  (fn as (a: unknown) => Promise<Response>)({
    params,
    ...doc_args(new Request(`https://x${path}`)),
  });

describe("old marketplace urls", () => {
  it("301 the profile to /org/<slug|id>, keeping the query", async () => {
    const db = test_db.current!.db;
    const slugged = await seed_npo(db, {
      registration_number: "EIN-SLUG",
      published: true,
      slug: "acme",
    });
    const bare = await seed_npo(db, {
      registration_number: "EIN-BARE",
      published: true,
    });

    expect(
      location(
        await call(loader, `/marketplace/${slugged!.id}`, {
          id: String(slugged!.id),
        })
      )
    ).toEqual([301, "/org/acme", MOVED]);
    expect(
      location(await call(loader, "/marketplace/acme?x=1", { id: "acme" }))
    ).toEqual([301, "/org/acme?x=1", MOVED]);
    expect(
      location(
        await call(loader, `/marketplace/${bare!.id}`, { id: String(bare!.id) })
      )
    ).toEqual([301, `/org/${bare!.id}`, MOVED]);
  });

  it("301 a slug in any case to the stored one, and 404 an unknown slug in place", async () => {
    const db = test_db.current!.db;
    await seed_npo(db, {
      registration_number: "EIN-CASE",
      published: true,
      slug: "mixed-case",
    });

    expect(
      location(
        await call(loader, "/marketplace/Mixed-Case?x=1", { id: "Mixed-Case" })
      )
    ).toEqual([301, "/org/mixed-case?x=1", MOVED]);

    const unknown = await call(loader, "/marketplace/no-such-org", {
      id: "no-such-org",
    }).catch((e: unknown) => e);
    expect(unknown).toBeInstanceOf(Response);
    expect((unknown as Response).status).toBe(404);
  });

  it("404 an inactive org in place", async () => {
    const db = test_db.current!.db;
    const off = await seed_npo(db, {
      registration_number: "EIN-OFF",
      slug: "gone-org",
      active: false,
    });
    for (const id of ["gone-org", String(off!.id)]) {
      const res = await call(loader, `/marketplace/${id}`, { id }).catch(
        (e: unknown) => e
      );
      expect((res as Response).status).toBe(404);
    }
  });

  it("404 an unpublished org in place, naming no slug", async () => {
    const db = test_db.current!.db;
    const hidden = await seed_npo(db, {
      registration_number: "EIN-HIDDEN",
      slug: "hidden-org",
      published: false,
    });
    for (const id of ["Hidden-Org", String(hidden!.id)]) {
      const res = await call(loader, `/marketplace/${id}`, { id }).catch(
        (e: unknown) => e
      );
      expect((res as Response).status).toBe(404);
      expect((res as Response).headers.get("location")).toBeNull();
      expect((res as Response).headers.get("cache-control")).toBe(PRIVATE);
    }
  });

  it("301 an unpublished org's program to its id url, naming no slug", async () => {
    const db = test_db.current!.db;
    const npo = await seed_npo(db, {
      registration_number: "EIN-PROG-HIDDEN",
      published: false,
      slug: "hidden-wells",
    });
    const res = await call(
      program_loader,
      `/marketplace/${npo!.id}/program/p1`,
      { id: String(npo!.id), program_id: "p1" }
    );
    expect(location(res)).toEqual([301, `/org/${npo!.id}/program/p1`, MOVED]);
  });

  it("302 a ready hosted org to its site, published or not, uncached", async () => {
    const db = test_db.current!.db;
    for (const [label, ein, published] of [
      ["mkt-hosted-pub", "EIN-MKT-HOSTED-1", true],
      ["mkt-hosted-priv", "EIN-MKT-HOSTED-2", false],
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
        expect(
          location(await call(loader, `/marketplace/${id}`, { id }))
        ).toEqual([302, `https://${label}.better.giving`, PRIVATE]);
      }
    }
  });

  it("treats a pending hosted site like a non-hosted org", async () => {
    const db = test_db.current!.db;
    const pub = await seed_npo(db, {
      registration_number: "EIN-MKT-PEND-1",
      slug: "mkt-pend-pub",
      published: true,
    });
    const priv = await seed_npo(db, {
      registration_number: "EIN-MKT-PEND-2",
      slug: "mkt-pend-priv",
      published: false,
    });
    await db.insert(hosted_sites).values([
      { npo_id: pub!.id, label: "mkt-pend-pub", state: "live" },
      { npo_id: priv!.id, label: "mkt-pend-priv", state: "live" },
    ]);

    expect(
      location(
        await call(loader, "/marketplace/mkt-pend-pub?x=1", {
          id: "mkt-pend-pub",
        })
      )
    ).toEqual([301, "/org/mkt-pend-pub?x=1", MOVED]);

    const res = await call(loader, "/marketplace/mkt-pend-priv", {
      id: "mkt-pend-priv",
    }).catch((e: unknown) => e);
    expect((res as Response).status).toBe(404);
  });

  it("fails soft and reports when the hosted site lookup errors", async () => {
    const db = test_db.current!.db;
    const npo = await seed_npo(db, {
      registration_number: "EIN-MKT-ERR",
      slug: "mkt-err",
      published: true,
    });
    await db.insert(hosted_sites).values({
      npo_id: npo!.id,
      label: "mkt-err",
      state: "live",
      ready_at: new Date().toISOString(),
    });
    const down = new Error("site lookup down");
    vi.spyOn(hosting_queries, "hosted_site_of").mockRejectedValueOnce(down);
    report_error.mockClear();

    expect(
      location(
        await call(loader, "/marketplace/mkt-err?x=1", { id: "mkt-err" })
      )
    ).toEqual([301, "/org/mkt-err?x=1", MOVED]);
    expect(report_error).toHaveBeenCalledOnce();
    expect(report_error).toHaveBeenCalledWith(down, { endow_id: npo!.id });
  });

  it("404 an unpublished org uncached and report when the hosted site lookup errors", async () => {
    const db = test_db.current!.db;
    const npo = await seed_npo(db, {
      registration_number: "EIN-MKT-PRIV-ERR",
      slug: "mkt-priv-err",
      published: false,
    });
    await db.insert(hosted_sites).values({
      npo_id: npo!.id,
      label: "mkt-priv-err",
      state: "live",
      ready_at: new Date().toISOString(),
    });
    const down = new Error("site lookup down");
    vi.spyOn(hosting_queries, "hosted_site_of").mockRejectedValueOnce(down);
    report_error.mockClear();

    const res = await call(loader, "/marketplace/mkt-priv-err", {
      id: "mkt-priv-err",
    }).catch((e: unknown) => e);
    expect(res).toBeInstanceOf(Response);
    expect((res as Response).status).toBe(404);
    expect((res as Response).headers.get("location")).toBeNull();
    expect((res as Response).headers.get("cache-control")).toBe(PRIVATE);
    expect(report_error).toHaveBeenCalledOnce();
    expect(report_error).toHaveBeenCalledWith(down, { endow_id: npo!.id });
  });

  it("rethrow without reporting when the request aborts during hosted site lookup", async () => {
    const db = test_db.current!.db;
    await seed_npo(db, {
      registration_number: "EIN-MKT-ABORT",
      slug: "mkt-abort",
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

    await expect(
      loader({
        params: { id: "mkt-abort" },
        ...doc_args(
          new Request("https://x/marketplace/mkt-abort", {
            signal: controller.signal,
          })
        ),
      } as any)
    ).rejects.toBe(reason);
    expect(report_error).not.toHaveBeenCalled();
  });

  it("301 a program to /org/<slug|id>/program/<id>", async () => {
    const db = test_db.current!.db;
    const npo = await seed_npo(db, {
      registration_number: "EIN-PROG",
      published: true,
      slug: "wells-org",
    });
    const res = await call(
      program_loader,
      `/marketplace/${npo!.id}/program/p1`,
      { id: String(npo!.id), program_id: "p1" }
    );
    expect(location(res)).toEqual([301, "/org/wells-org/program/p1", MOVED]);
  });
});
