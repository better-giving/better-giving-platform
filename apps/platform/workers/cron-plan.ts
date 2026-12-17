import { GRANTS_CRON } from "../lib/constants/grants.ts";

// UTC scheduled triggers. Share the mapping between cron-tick and scheduled;
// cloudflare.config.ts declares the same literals without importing this module
// (workers/cloudflare-config.test.ts holds the two in sync).
export const HANDOFF = {
  "30 2 * * *": "wise-returns",
  "*/15 * * * *": "owed-notices",
  [GRANTS_CRON]: "grants",
  "0 0 1 * *": "commissions",
  "0 */6 * * *": "currencies",
  "0 6 * * *": "nav-update",
  "0 0 * * *": "savings-snapshot",
  "0 3 * * *": "connector-sweep",
} as const;
export type HandoffJob = (typeof HANDOFF)[keyof typeof HANDOFF];
export type TickJob = HandoffJob | "grants-execute";

// Offset staging by one minute so a lingering production trigger cannot
// start partner reconciliation while the new schedules propagate.
export const PARTNER_CRON = "1,11,21,31,41,51 * * * *";
