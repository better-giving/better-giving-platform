import { mint_key } from "$/partner/keys";
import type { DbOrTx } from "$/pg/queries/helpers";
import type { TestDb } from "$/pg/test-utils/pglite";

/** the id of a live partner key minted for `npo_id`, used by tests that seed
 * legacy pre-Service-Binding hosted-site rows with a `partner_key_id` */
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
