import { is_custom, tokens_map } from "@better-giving/crypto";
import { donation_quote } from "@/nowpayments/min";
import type { ITokenEstimate } from "@/types/token-estimate";
import { coingecko } from "$/kit/coingecko";
import { np } from "$/kit/nowpayments";

/** a token's minimum gift and USD price, as `GET /api/tokens/{code}/estimate`
 * and the Partner API's copy of it answer. null for a code no token has; a
 * NOWPayments or CoinGecko failure throws */
export async function token_estimate(
  code: string
): Promise<ITokenEstimate | null> {
  // own keys only: `constructor` and the like are not token codes
  if (!Object.hasOwn(tokens_map, code)) return null;
  const tkn = tokens_map[code];

  if (is_custom(tkn.id)) {
    //get usd rate from coingecko
    const res = await coingecko((x) => {
      // `?` inside pathname is encoded into the path, so coingecko never sees
      // the query and answers 404 for every custom token
      x.pathname = "api/v3/simple/price";
      x.searchParams.set("ids", tkn.cg_id);
      x.searchParams.set("vs_currencies", "usd");
      return x;
    });

    // an Error, not the Response: report_error drops a thrown 4xx Response
    // (coingecko's 429) as the caller's fault
    if (!res.ok) {
      throw new Error(`coingecko answered ${res.status} /api/v3/simple/price`);
    }
    const {
      [tkn.cg_id]: { usd: usdpu },
    } = await res.json();

    return { min: 1 / usdpu, usdpu };
  }

  const { min, usdpu } = await donation_quote(np, tkn.code);
  return { min, usdpu };
}
