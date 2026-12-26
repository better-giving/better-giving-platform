import { eq } from "drizzle-orm";
import { currency_rates_get } from "../pg/queries/country";
import type { DbOrTx } from "../pg/queries/helpers";
import { config } from "../pg/schema/country";

/** the `config` row holding the codes stripe charges for a us account. the
 * platform's schedule writes it with the rates and the partner api reads it, so
 * a site is offered the currencies better.giving's own form lists */
const KEY = "stripe_currencies";

/** saves the codes stripe charges now. throws, and leaves the saved list as it
 * is, when the read came back without usd */
export async function save_stripe_currencies(
  db: DbOrTx,
  codes: string[]
): Promise<void> {
  const value = codes.map((c) => c.toUpperCase()).sort();
  if (!value.includes("USD")) {
    throw new Error("stripe's supported currencies have no usd");
  }
  await db
    .insert(config)
    .values({ key: KEY, value })
    .onConflictDoUpdate({ target: config.key, set: { value } });
}

export interface ICurrency {
  code: string;
  /** units of the currency for one usd */
  upusd: number;
}

/** the currencies a gift can be made in: usd first, then each saved code there
 * is a rate for. usd alone until a list is saved */
export async function gift_currencies(db: DbOrTx): Promise<ICurrency[]> {
  const [saved] = await db
    .select({ value: config.value })
    .from(config)
    .where(eq(config.key, KEY));
  const rates = saved ? (await currency_rates_get("USD", db))?.rates : null;
  const others = ((saved?.value ?? []) as string[]).flatMap((code) => {
    const upusd = rates?.[code];
    return code !== "USD" && upusd ? [{ code, upusd }] : [];
  });
  return [{ code: "USD", upusd: 1 }, ...others];
}
