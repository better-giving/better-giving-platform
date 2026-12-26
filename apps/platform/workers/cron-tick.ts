import { GRANTS_EXEC_DELAY_DAYS } from "@/constants/grants";
import { report_error } from "@/errors/report";
import { CRON_TICK } from "@/queue/envelope";
import { schedule } from "$/kit/queue";
import { HANDOFF, type TickJob } from "./cron-plan";

const DAY = 86400000;
interface Tick {
  job: TickJob;
  at: number;
}
// Never let an off-calendar message create another key for the same run.
// A grant payment carries the original notice slot, not its delivery date.
function valid_slot(job: TickJob, at: number): boolean {
  const date = new Date(at);
  const minutes = date.getUTCHours() * 60 + date.getUTCMinutes();
  switch (job) {
    case "owed-notices":
      return minutes % 15 === 0;
    case "currencies":
      return minutes % 360 === 0;
    case "nav-update":
      return minutes === 360;
    case "savings-snapshot":
      return minutes === 0;
    case "wise-returns":
      return minutes === 150;
    case "connector-sweep":
      return minutes === 180;
    case "commissions":
      return minutes === 0 && date.getUTCDate() === 1;
    case "grants":
    case "grants-execute":
      return minutes === 0 && (date.getUTCDate() - 1) % 3 === 0;
  }
}
export function tick(payload: unknown): Tick | null {
  if (!payload || typeof payload !== "object") return null;
  const { job, at } = payload as Tick;
  if (job !== "grants-execute" && !Object.values(HANDOFF).includes(job))
    return null;
  if (
    !Number.isSafeInteger(at) ||
    at <= 0 ||
    at > Date.now() ||
    at % 60000 !== 0 ||
    !valid_slot(job, at)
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
    delay_s:
      job === "grants-execute" ? (GRANTS_EXEC_DELAY_DAYS * DAY) / 1000 : 0,
  });
}

// Payment follows a successful notice and can never start early.
export function allowed(t: Tick) {
  return (
    t.job !== "grants-execute" ||
    Date.now() >= t.at + GRANTS_EXEC_DELAY_DAYS * DAY
  );
}

// Only refreshes, the owed-notice poll, and the connector sweep are safe to
// repeat automatically. A crash after starting a financial write requires
// reconciliation.
export function replayable(t: Tick) {
  return (
    t.job === "currencies" ||
    t.job === "owed-notices" ||
    t.job === "connector-sweep"
  );
}
export async function run_tick({ job, at }: Tick) {
  switch (job) {
    case "grants": {
      const notice = await import("#/routes/api.cron.grants/notif");
      const result = await notice.index({ require_delivery: true });
      if (result === "empty") {
        // The payment run normally checks stuck claims. No run will follow.
        const grants = await import("#/routes/api.cron.grants/handler");
        await grants.alert_unsettled_claims();
        return;
      }
      if (result !== "sent") throw new Error("grant notice delivery failed");
      await submit_tick("grants-execute", at);
      return;
    }
    case "grants-execute":
    case "commissions": {
      const handler =
        job === "grants-execute"
          ? await import("#/routes/api.cron.grants/handler")
          : await import("#/routes/api.cron.commissions/handler");
      if ((await handler.index()).statusCode >= 400)
        throw new Error("payment job failed");
      return;
    }
    case "currencies":
      await (await import("#/routes/api.cron.currencies/handler")).index();
      return;
    case "nav-update":
      await (await import("#/routes/api.cron.nav-update/handler")).index();
      return;
    case "savings-snapshot":
      await (
        await import("#/routes/api.cron.savings-snapshot/handler")
      ).index();
      return;
    case "wise-returns":
      await (await import("#/routes/api.cron.wise-returns/handler")).index();
      return;
    case "owed-notices": {
      const [{ refresh_open_coins }, { db }, notices] = await Promise.all([
        import("$/open-coins"),
        import("$/pg/db"),
        import("#/routes/api.cron.owed-notices/handler"),
      ]);
      // This tick also saves the coins NOWPayments takes now. A failed refresh
      // is only reported: the saved list stays, the next tick tries again, and
      // the notices still go out.
      await refresh_open_coins(db).catch((err) =>
        report_error(err, { where: "open coins" })
      );
      await notices.index();
      return;
    }
    case "connector-sweep": {
      const [{ sweep }, { db }] = await Promise.all([
        import("$/connector/keys"),
        import("$/pg/db"),
      ]);
      await sweep(db);
      return;
    }
  }
}
