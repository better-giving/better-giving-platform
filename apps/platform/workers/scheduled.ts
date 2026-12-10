// the cloudflare target's cron triggers: each expression in wrangler.jsonc
// `triggers.crons` runs the handler its qstash route runs, in-process, inside a
// db scope of its own. the vercel target never builds it: qstash calls the
// routes there.
import { index as grants_execute } from "#/routes/api.cron.grants/handler";
import { partner_events_tick } from "#/routes/api.cron.partner-events/tick";
import { with_db_scope } from "$/pg/db";
import type { IWaitUntil } from "$/pg/db-scope";

type Job = "grants-execute" | "partner-events";

/** the job each cron in wrangler.jsonc `triggers.crons` runs (UTC) */
export const SCHEDULE: Record<string, Job> = {
  // the day after each grants notice: lib/constants/grants.ts's GRANTS_CRON
  // (days 1, 4, … 31) plus GRANTS_EXEC_DELAY_DAYS. the 2nd … 29th are one
  // cron; the 1st is a second, because the 31st's notice executes on the 1st
  // of the next month, and so does February 28th's in a common year (hence
  // March in its months). in a leap year March 1st pays whatever is still
  // pending, or sends the "no grants to process" notice
  "0 0 2,5,8,11,14,17,20,23,26,29 * *": "grants-execute",
  "0 0 1 1,2,3,4,6,8,9,11 *": "grants-execute",
  // placeholder: qstash's partner-events schedule is not in the repo
  "*/10 * * * *": "partner-events",
};

const JOBS: Record<Job, () => Promise<void>> = {
  "grants-execute": async () => {
    const run = await grants_execute();
    if (run.statusCode >= 500) throw new Error(`grants-execute: ${run.body}`);
  },
  "partner-events": async () => {
    if (!(await partner_events_tick())) {
      throw new Error("partner-events: a pass failed");
    }
  },
};

/**
 * runs the job on `cron` when `enabled` (the CRON_JOBS var, comma-separated
 * job names) names it, and otherwise only logs the skip: both jobs move money
 * or post to partners, so a worker runs none until its stage opts in. throws
 * when the job fails, so the cron event records it.
 */
export async function run_scheduled(
  cron: string,
  ctx: IWaitUntil,
  enabled = process.env.CRON_JOBS
): Promise<void> {
  const job = SCHEDULE[cron];
  if (!job) throw new Error(`no job runs on cron "${cron}"`);
  const on = (enabled ?? "").split(",").map((j) => j.trim());
  if (!on.includes(job)) {
    console.info(`${job} skipped: CRON_JOBS does not name it`);
    return;
  }
  await with_db_scope(ctx, JOBS[job]);
}
