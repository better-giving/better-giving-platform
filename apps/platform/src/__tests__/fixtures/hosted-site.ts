import { mint_key } from "$/partner/keys";
import type { DbOrTx } from "$/pg/queries/helpers";
import type { TestDb } from "$/pg/test-utils/pglite";

/** the id of a live partner key minted for `npo_id`: what a hosted site holds
 * as `partner_key_id` once hosting has been given its key. a site row without
 * one is not ready, whatever its `ready_at` says */
export async function seed_site_key(
  db: TestDb["db"],
  npo_id: number
): Promise<string> {
  const minted = await mint_key(db as unknown as DbOrTx, {
    npo_id,
    minted_by: null,
  });
  return minted.id;
}
