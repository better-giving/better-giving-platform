import { CRON_TICK } from "@/queue/envelope";
import { schedule } from "$/kit/queue";
import { enabled_jobs, type TickJob } from "./cron-plan";

interface Tick {
  job: TickJob;
  at: number;
}

export function tick(payload: unknown): Tick | null {
  if (!payload || typeof payload !== "object") return null;
  const { job, at } = payload as Tick;
  if (
    job !== "owed-notices" ||
    !Number.isSafeInteger(at) ||
    at <= 0 ||
    at > Date.now() ||
    at % (15 * 60000) !== 0
  )
    return null;
  return { job, at };
}

export function submit_tick(job: TickJob, at: number) {
  if (!tick({ job, at })) throw new Error("invalid scheduled time");
  return schedule({
    id: CRON_TICK,
    payload: { job, at },
    dedupe: `cron.${job}_${at}`,
    delay_s: 0,
  });
}

export function allowed(t: Tick) {
  return enabled_jobs(process.env.CRON_JOBS).has(t.job);
}
