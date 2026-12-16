// The notice poll is the first schedule to move. Register it only after
// the previous scheduler has stopped handing off new polls.
export const HANDOFF = { "*/15 * * * *": "owed-notices" } as const;
export type TickJob = (typeof HANDOFF)[keyof typeof HANDOFF];

export function enabled_jobs(enabled?: string) {
  return new Set((enabled ?? "").split(",").map((x) => x.trim()));
}

export function handoff_crons(enabled?: string) {
  const on = enabled_jobs(enabled);
  return Object.entries(HANDOFF)
    .filter(([, job]) => on.has(job))
    .map(([cron]) => cron);
}
