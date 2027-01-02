import type { IDonationSettled } from "@/donations";
import type { IMsg } from "@/queue/types";
import { enqueue } from "$/kit/queue";
import type { DbOrTx } from "$/pg/queries/helpers";
import { npo_lock_many } from "$/pg/queries/npo";
import { settle_npo } from "$/settlement/settle-npo";
import { partition_destinations } from "./partition-destinations";

// test orchestrator: partition → settle each npo in one transaction
export async function settle_donation(db: DbOrTx, don: IDonationSettled) {
  const { destinations } = await partition_destinations(don);
  const all_msgs = await db.transaction(async (tx) => {
    if (destinations.length > 1) {
      await npo_lock_many(
        tx,
        destinations.map((d) => +d.id)
      );
    }
    const msgs: IMsg[] = [];
    for (const dest of destinations) {
      msgs.push(...(await settle_npo(tx, dest)).msgs);
    }
    return msgs;
  });
  if (all_msgs.length) await enqueue(...all_msgs);
}
