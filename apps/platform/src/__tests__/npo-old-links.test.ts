import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { loader as donate } from "#/api/donate-loader";
import { loader as profile } from "#/routes/_app.profile.$id/route";
import { loader as api } from "#/routes/api.npos.$id";
import { loader as marketplace } from "#/routes/marketplace_.$id/route";
import { loader as legacy_program } from "#/routes/marketplace_.$id_.program.$program_id/route";
import { loader as campaign } from "#/routes/org.$org.$campaign/api";
import { loader as page } from "#/routes/org.$org._index/api";
import { loader as program } from "#/routes/org.$org.program.$program_id/api";
import { seed_npo, seed_user } from "$/__tests__/fixtures/funds";
import { doc_args } from "$/__tests__/fixtures/route-args";
import { campaigns } from "$/pg/schema/campaign";
import { hosted_sites } from "$/pg/schema/hosted-sites";
import { npo_slug_history } from "$/pg/schema/npo";
import { programs } from "$/pg/schema/program";
import { create_test_db, type TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));

vi.mock("$/pg/db", () => ({
  db: new Proxy(
    {},
    {
      get(_, prop) {
        return (test_db.current!.db as any)[prop];
      },
    }
  ),
}));

vi.mock("#/.server/auth", async () =>
  (await import("$/auth/test-utils")).make_auth_mock({
    session: { user: null },
  })
);
vi.mock("$/clef", () => ({ clef_choice: async () => null }));

const pid = crypto.randomUUID();
let owner: number;

beforeAll(async () => {
  test_db.current = await create_test_db();
  const { db } = test_db.current;
  const creator = await seed_user(db, "maker@example.org");
  owner = (await seed_npo(db, { slug: "river-fund", published: true })).id;
  const other = await seed_npo(db, {
    slug: "lake",
    registration_number: "EIN-LAKE",
    published: true,
  });
  await db.insert(programs).values({
    id: pid,
    npo_id: owner,
    title: "Wells",
    description_pt: "[]",
  });
  for (const id of [other.id, owner]) {
    await db.insert(campaigns).values({
      id: `winter-${id}`,
      creator_id: creator.id,
      owner_npo_id: id,
      name: "Winter drive",
      slug: "winter",
      status: "live",
      published_at: "2026-01-01T00:00:00.000Z",
    });
  }
  await db.insert(npo_slug_history).values([
    { slug: "pond", npo_id: other.id },
    { slug: "river", npo_id: owner },
    { slug: "river-trust", npo_id: owner },
  ]);
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

function args(path: string, params: Record<string, string>) {
  return { ...doc_args(new Request(`https://x${path}`)), params } as any;
}

async function redirect(result: Promise<unknown>, location: string) {
  const response = await result.catch((err: unknown) => err);
  expect(response).toBeInstanceOf(Response);
  expect((response as Response).status).toBe(301);
  expect((response as Response).headers.get("location")).toBe(location);
}

it.each(["RIVER", "river-trust"])(
  "keeps %s links with their original recipient",
  async (org) => {
    const id = org;
    const query = "?amount=50&ref=letter";
    await redirect(
      page(args(`/org/${org}${query}`, { org })),
      `/org/river-fund${query}`
    );
    await redirect(
      marketplace(args(`/marketplace/${id}${query}`, { id })),
      `/org/river-fund${query}`
    );
    await redirect(
      campaign(args(`/org/${org}/winter${query}`, { org, campaign: "winter" })),
      `/org/river-fund/winter${query}`
    );

    const program_path = `/org/${org}/program/${pid}${query}`;
    await redirect(
      legacy_program(
        args(`/marketplace/${id}/program/${pid}${query}`, {
          id,
          program_id: pid,
        })
      ),
      program_path
    );
    const recipient = { id: owner, slug: "river-fund" };
    await expect(
      program(args(program_path, { org, program_id: pid }))
    ).resolves.toMatchObject({
      npo: recipient,
      prog: { id: pid },
      url: `https://x/org/river-fund/program/${pid}`,
    });
    await expect(
      donate(args(`/donate/${id}?programId=${pid}`, { id }))
    ).resolves.toMatchObject({
      data: { id: owner, endow: recipient, program: { id: pid } },
    });
    const response = await api(args(`/api/npos/${id}`, { id }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject(recipient);
  }
);

it("redirects a historical slug for an unpublished hosted nonprofit to its site", async () => {
  const { db } = test_db.current!;
  const hosted = await seed_npo(db, {
    slug: "hosted-hidden",
    registration_number: "EIN-HOSTED-HIDDEN",
    published: false,
  });
  await db.insert(npo_slug_history).values({
    slug: "hosted-legacy",
    npo_id: hosted.id,
  });
  await db.insert(hosted_sites).values({
    npo_id: hosted.id,
    label: "hosted-hidden",
    state: "live",
    ready_at: new Date().toISOString(),
  });

  const expect_site = async (result: Promise<unknown>) => {
    const res = await result.catch((err: unknown) => err);
    expect(res).toBeInstanceOf(Response);
    expect((res as Response).status).toBe(302);
    expect((res as Response).headers.get("location")).toBe(
      "https://hosted-hidden.better.giving"
    );
    expect((res as Response).headers.get("cache-control")).toBe(
      "private, no-store"
    );
  };

  await expect_site(page(args("/org/hosted-legacy", { org: "hosted-legacy" })));
  await expect_site(
    marketplace(args("/marketplace/hosted-legacy", { id: "hosted-legacy" }))
  );
  await expect_site(
    profile(args("/profile/hosted-legacy", { id: "hosted-legacy" }))
  );
});
