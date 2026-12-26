import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { seed_npo } from "$/__tests__/fixtures/funds";
import { seal, unseal } from "../partner/keys";
import type { DbOrTx } from "../pg/queries/helpers";
import { hosted_photo_links, hosted_sites } from "../pg/schema/hosted-sites";
import { npos } from "../pg/schema/npo";
import { create_test_db, type TestDb } from "../pg/test-utils/pglite";
import { read_hosted_photo_page } from "./hosted-photo";
import { sweep } from "./keys";
import { HOSTED_UPLOAD_WINDOW_MS } from "./photo-link-windows";

const as_db = (x: unknown) => x as DbOrTx;
const NOW = new Date("2026-12-05T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const hex = (c: string) => c.repeat(64);

let t: TestDb;

beforeAll(async () => {
  t = await create_test_db();
}, 30_000);

afterAll(async () => {
  await t?.client.close();
});

beforeEach(async () => {
  await t.db.delete(hosted_photo_links);
  await t.db.delete(hosted_sites);
  await t.db.delete(npos);
});

const seed_site = async () => {
  const npo = (await seed_npo(t.db, {
    slug: "hope-water",
    name: "Hope Water",
    registration_number: "EIN-SW1",
  }))!;
  await t.db.insert(hosted_sites).values({
    npo_id: npo.id,
    label: "hope-water",
    state: "live",
    ready_at: NOW.toISOString(),
    connector_key_sealed: seal("site-connector-key"),
  });
  return npo;
};

const link = (npo_id: number, c: string, expires: Date) => ({
  id: `link-${c}`,
  token_hash: hex(c),
  npo_id,
  site_token_sealed: seal("site-token"),
  expires_at: expires.toISOString(),
});

describe("the connector sweep and a hosted site", () => {
  test("deletes hosted photo links past their expiry and keeps live ones", async () => {
    const npo = await seed_site();
    await t.db
      .insert(hosted_photo_links)
      .values([
        link(npo.id, "a", new Date(NOW.getTime() - HOUR)),
        link(npo.id, "b", new Date(NOW.getTime() + HOUR)),
      ]);

    const swept = await sweep(as_db(t.db), NOW);

    expect(swept.photo_links_deleted).toBe(1);
    const left = await t.db.select().from(hosted_photo_links);
    expect(left.map((l) => l.id)).toEqual(["link-b"]);
  });

  test("keeps a link whose upload can still finish, and deletes it once the window has passed", async () => {
    const npo = await seed_site();
    const expired = new Date(NOW.getTime() - 30_000);
    await t.db.insert(hosted_photo_links).values([
      // claimed one second before it expired: its upload is still with the site
      {
        ...link(npo.id, "c", expired),
        used_at: new Date(expired.getTime() - 1000).toISOString(),
      },
      // expired and never claimed: inside the window it is still kept
      link(npo.id, "d", expired),
    ]);

    const inside = await sweep(as_db(t.db), NOW);

    expect(inside.photo_links_deleted).toBe(0);
    expect(await t.db.select().from(hosted_photo_links)).toHaveLength(2);

    const after = new Date(expired.getTime() + HOSTED_UPLOAD_WINDOW_MS + 1000);
    const outside = await sweep(as_db(t.db), after);

    expect(outside.photo_links_deleted).toBe(2);
    expect(await t.db.select().from(hosted_photo_links)).toHaveLength(0);
  });

  test("keeps a claimed link that has not expired, and an unclaimed one one second inside the window", async () => {
    const npo = await seed_site();
    const claimed_at = new Date(NOW.getTime() - HOSTED_UPLOAD_WINDOW_MS - 1000);
    await t.db.insert(hosted_photo_links).values([
      // claimed longer ago than the window, but the link is still unexpired
      {
        ...link(npo.id, "e", new Date(NOW.getTime() + HOUR)),
        used_at: claimed_at.toISOString(),
      },
      link(
        npo.id,
        "f",
        new Date(NOW.getTime() - HOSTED_UPLOAD_WINDOW_MS + 1000)
      ),
    ]);

    const swept = await sweep(as_db(t.db), NOW);

    expect(swept.photo_links_deleted).toBe(0);
    expect(await t.db.select().from(hosted_photo_links)).toHaveLength(2);
  });

  test("keeps a link that saved a photo, as the classic sweep does, and it still reads saved", async () => {
    const npo = await seed_site();
    const token = "T".repeat(43);
    await t.db.insert(hosted_photo_links).values([
      {
        ...link(npo.id, "a", new Date(NOW.getTime() - 400 * 24 * HOUR)),
        token_hash: createHash("sha256").update(token).digest("hex"),
        used_at: new Date(NOW.getTime() - 401 * 24 * HOUR).toISOString(),
        saved_at: new Date(NOW.getTime() - 401 * 24 * HOUR).toISOString(),
        campaign_name: "Wells for Hope",
      },
      link(npo.id, "b", new Date(NOW.getTime() - 400 * 24 * HOUR)),
    ]);

    const swept = await sweep(as_db(t.db), NOW);

    expect(swept.photo_links_deleted).toBe(1);
    const left = await t.db.select().from(hosted_photo_links);
    expect(left.map((l) => l.id)).toEqual(["link-a"]);
    const page = await read_hosted_photo_page(as_db(t.db), token);
    expect(page?.page).toEqual({
      state: "saved",
      campaign: "Wells for Hope",
      photo: null,
    });
  });

  test("hosted_photo_links.npo_id is indexed, so a nonprofit's delete does not scan it", async () => {
    const rows = await t.db.execute(
      sql`select indexdef from pg_indexes where tablename = 'hosted_photo_links' and indexname = 'hosted_photo_links_npo_id_idx'`
    );
    const found = Array.isArray(rows)
      ? rows
      : (rows as { rows: unknown[] }).rows;
    expect(found).toHaveLength(1);
    expect(JSON.stringify(found[0])).toContain("(npo_id)");
  });

  test("leaves a hosted site's connector key unchanged", async () => {
    const npo = await seed_site();
    const [before] = await t.db
      .select()
      .from(hosted_sites)
      .where(eq(hosted_sites.npo_id, npo.id));

    // far past every window the sweep applies to a key
    await sweep(as_db(t.db), new Date(NOW.getTime() + 400 * 24 * HOUR));

    const [after] = await t.db
      .select()
      .from(hosted_sites)
      .where(eq(hosted_sites.npo_id, npo.id));
    expect(after.connector_key_sealed).toBe(before.connector_key_sealed);
    expect(unseal(after.connector_key_sealed!)).toBe("site-connector-key");
    expect(after.state).toBe("live");
  });
});
