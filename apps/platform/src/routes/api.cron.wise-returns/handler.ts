import { wise } from "$/kit/wise";
import { poll_wise_returns } from "$/payouts/wise-return";

/** finds the grants runs whose wise transfer came back, and takes each back
 * into the npo's books (`$/payouts/wise-return.ts`) */
export async function index() {
  await poll_wise_returns(async (id) => {
    const t = await wise.transfer_get(id);
    if (!t.status) throw new Error(`wise transfer ${id} has no status`);
    return {
      status: t.status,
      recipient: t.targetAccount == null ? undefined : String(t.targetAccount),
      figures: {
        source_value: t.sourceValue,
        source_currency: t.sourceCurrency,
        target_value: t.targetValue,
        target_currency: t.targetCurrency,
      },
    };
  });
}
