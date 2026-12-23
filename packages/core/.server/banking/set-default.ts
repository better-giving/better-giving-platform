import { msg } from "@/queue";
import { enqueue } from "../kit/queue";
import { bapp_get, bapp_set_default } from "../pg/queries/banking";
import { ONLY_APPROVED_DEFAULT } from "./messages";

export type DefaultOutcome =
  | { ok: true }
  | { not_found: true }
  | { refusal: string };

/** makes `bank_id` the npo's default payout method, by the banking page's
 * rules: only an approved one, and the notice that the default moved. one
 * already the default is left as it is */
export async function set_default_core(
  npo_id: number,
  bank_id: number
): Promise<DefaultOutcome> {
  const x = await bapp_get(bank_id.toString());
  if (!x || x.npo_id !== npo_id) return { not_found: true };
  if (x.status === "default") return { ok: true };
  if (x.status !== "approved") return { refusal: ONLY_APPROVED_DEFAULT };

  // re-checked in the write: the method can change state after the read above
  const promoted = await bapp_set_default(bank_id.toString(), npo_id);
  if (!promoted) return { refusal: ONLY_APPROVED_DEFAULT };
  await enqueue(
    msg("banking-default", {
      npo_id,
      bank_id: x.id,
      bank_summary: x.bank_summary,
      changed_at: new Date().toISOString(),
    })
  );
  return { ok: true };
}
