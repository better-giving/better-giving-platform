import { partner_events_tick } from "#/routes/api.cron.partner-events/tick";
import { with_db_scope } from "$/pg/db";
import type { IWaitUntil } from "$/pg/db-scope";
import { HANDOFF, PARTNER_CRON } from "./cron-plan";

// Deployment registers every production schedule. There is no independent
// grant payment timer, even if an old trigger fires during propagation.
export async function run_scheduled(
  cron: string,
  ctx: IWaitUntil,
  at?: number
): Promise<void> {
  if (cron === PARTNER_CRON && process.env.STAGE === "staging") {
    await with_db_scope(ctx, async () => {
      if (!(await partner_events_tick()))
        throw new Error("partner-events: a pass failed");
    });
    return;
  }
  if (!Object.hasOwn(HANDOFF, cron))
    throw new Error("no job runs on this cron");
  if (at === undefined) throw new Error("missing scheduled time");
  const target = HANDOFF[cron as keyof typeof HANDOFF];
  await with_db_scope(ctx, async () => {
    const { submit_tick } = await import("./cron-tick");
    // Retries and delivery jitter belong to the same UTC minute.
    await submit_tick(target, Math.floor(at / 60000) * 60000);
  });
}
