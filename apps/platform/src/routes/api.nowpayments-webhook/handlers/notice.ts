import { msg } from "@/queue";
import type { Alert } from "@/slack";
import { stage } from "$/env";
import { enqueue, enqueue_daily } from "$/kit/queue";

export interface INotice {
  /** the queue's dedupe key — a redelivery inside its window posts nothing */
  key: string;
  alert: Omit<Alert, "from">;
}

const as_msg = ({ key, alert }: INotice) =>
  msg("fiat-notice", {
    id: key,
    alert: { from: `nowpayments-webhook-${stage}`, ...alert },
  });

/** queued, not posted: the queue retries a refused slack post */
export const notify = (n: INotice) => enqueue(as_msg(n));

/** `notify`, once a day per key */
export const notify_daily = (n: INotice) => enqueue_daily(as_msg(n));
