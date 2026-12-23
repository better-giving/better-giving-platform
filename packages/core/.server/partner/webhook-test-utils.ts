import { seed_npo, seed_user } from "$/__tests__/fixtures/funds";
import type { DbOrTx } from "../pg/queries/helpers";
import { partner_events } from "../pg/schema/partner";
import type { TestDb } from "../pg/test-utils/pglite";
import { mint_key } from "./keys";

/** a nonprofit with a tenant (and a key), for the webhook endpoint tests */
export async function seed_tenant(t: TestDb, n: number): Promise<number> {
  const staff = (await seed_user(t.db, `wh-staff-${n}@test.com`))!;
  const npo = (await seed_npo(t.db, { registration_number: `EIN-WH${n}` }))!;
  await mint_key(t.db as unknown as DbOrTx, {
    npo_id: npo.id,
    minted_by: staff.id,
  });
  return npo.id;
}

let seq = 0;

/** one event row, written straight (no queue), `age_days` old; a later one has the
 * higher `seq`, and at the same `age_days` is newer */
export async function insert_event(
  t: TestDb,
  npo_id: number,
  opts: { type?: string; age_days?: number; id?: string } = {}
): Promise<string> {
  seq += 1;
  const id = opts.id ?? `evt_${crypto.randomUUID()}`;
  await t.db.insert(partner_events).values({
    id,
    npo_id,
    seq: 10_000 + seq,
    type: opts.type ?? "payment.settled",
    dedupe_key: `k-${id}`,
    data: { n: seq },
    created_at: new Date(
      Date.now() - (opts.age_days ?? 0) * 24 * 3600 * 1000 - 60_000 + seq
    ).toISOString(),
  });
  return id;
}

/** two nonprofits, each with a live key, for a route test */
export async function seed_two(t: TestDb) {
  const staff = (await seed_user(t.db, "ada@test.com"))!;
  const out = [];
  for (const ein of ["EIN-MINE", "EIN-THEM"]) {
    const npo = (await seed_npo(t.db, { registration_number: ein }))!;
    const k = await mint_key(t.db as unknown as DbOrTx, {
      npo_id: npo.id,
      minted_by: staff.id,
    });
    out.push({ npo: npo.id, key: k.key });
  }
  return { mine: out[0], theirs: out[1] };
}

/** a route's loader or action, called as apps/partner-api/src/app.ts does */
export const call = (
  handler: (args: never) => unknown,
  method: string,
  token: string | null,
  opts: { path?: string; params?: Record<string, string>; body?: unknown } = {}
) =>
  handler({
    request: new Request(
      `https://app.test/api/partner/v1/webhook-endpoints${opts.path ?? ""}`,
      {
        method,
        headers: {
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          "content-type": "application/json",
        },
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      }
    ),
    params: opts.params ?? {},
    context: {},
  } as never) as Promise<Response>;

/** the last 4 characters of a `whsec_` secret as the API shows them: the value
 * as shown to the partner, without the prefix and the `=` padding (written out
 * here, not shared with the code) */
export const shown_last4 = (secret: string): string =>
  secret
    .replace(/^whsec_/, "")
    .replace(/=+$/, "")
    .slice(-4);
