import { type IToken, is_custom, tokens_list } from "@better-giving/crypto";
import { eq } from "drizzle-orm";
import { np } from "./kit/nowpayments";
import type { DbOrTx } from "./pg/queries/helpers";
import { config } from "./pg/schema/country";

/** the `config` row holding the last good list of codes nowpayments takes. the
 * platform's schedule writes it and both Workers read it, so they offer the
 * same coins */
const KEY = "nowpayments_currencies";

/** saves the coins nowpayments takes now. throws, and leaves the saved list as
 * it is, when the read fails or has none of our coins */
export async function refresh_open_coins(db: DbOrTx): Promise<void> {
  const codes = await np.currencies();
  if (!tokens_list.some((t) => codes.includes(t.code.toLowerCase()))) {
    throw new Error("nowpayments v1/currencies has none of our coins");
  }
  await db
    .insert(config)
    .values({ key: KEY, value: codes })
    .onConflictDoUpdate({ target: config.key, set: { value: codes } });
}

/** whether a donor can pick a coin now, by the saved list. a custom token isn't
 * paid through nowpayments, so it is always open; until a list is saved, every
 * coin is */
export async function open_coins(db: DbOrTx): Promise<(t: IToken) => boolean> {
  const [row] = await db
    .select({ value: config.value })
    .from(config)
    .where(eq(config.key, KEY));
  if (!row) return () => true;
  const codes = new Set(row.value as string[]);
  return (t) => is_custom(t.id) || codes.has(t.code.toLowerCase());
}
