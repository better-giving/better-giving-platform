import type { IAttempt, INowpaymentsRecheckPayload } from "@/queue";
import { dispatch } from "../api.nowpayments-webhook/handlers/dispatch";
import {
  give_up,
  UnconfirmedError,
} from "../api.nowpayments-webhook/handlers/lookup";

/**
 * looks a payment up again for a notice nowpayments' record didn't bear out,
 * through the checks the notice itself went through. a throw asks the queue
 * for the next try; the last tells staff.
 */
export async function handle_nowpayments_recheck(
  notice: INowpaymentsRecheckPayload,
  { last }: IAttempt
): Promise<void> {
  try {
    await dispatch(notice);
  } catch (err) {
    if (!last) throw err;
    await give_up(notice, err);
    // the staff notice is all there is to do about a lookup; anything else can
    // be a fault of ours, so the throw has the queue dead-letter and report it
    if (!(err instanceof UnconfirmedError)) throw err;
  }
}
