import { and, asc, eq, inArray, isNotNull, notInArray, sql } from "drizzle-orm";
import { neonConfig, Pool } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-serverless";
import ws from "ws";
import type { Db } from "../../../packages/core/.server/pg/db";
import { payouts, settlements } from "../../../packages/core/.server/pg/schema/payout";
import { CANCELLED, DELIVERED_STATES, ON_PATH } from "../../../packages/core/lib/payouts/wise-path";

/**
 * brings the payout history from before "a payout settles when Wise reports it
 * sent" to the new meaning, from each run's stored Wise state
 * (`settlements.status`). a grants run used to turn its payouts `settled` the
 * moment it was funded; now they are `processing` until the transfer is
 * reported sent, and `bounced` while Wise reports it off the ordinary path.
 *
 * for every settlement of a real transfer (`other_id` set, amount above 0)
 * whose payouts (`settled_id`) are still `settled`:
 *
 * - stored state `outgoing_payment_sent`, or the older `settled`: delivered
 *   history, left `settled`.
 * - stored state `cancelled`: a manual cancel, left as it is.
 * - stored state on the ordinary path before delivery (`incoming_payment_*`,
 *   `processing`, `funds_converted`), or never read (`""`): `processing`; the
 *   next poll settles or bounces it.
 * - stored state off the ordinary path (`bounced_back`,
 *   `charged_back`, anything Wise adds): `bounced`.
 * - `returned`, `awaiting_repair`, `funds_refunded`: nothing to do, their
 *   payouts are already taken back or being repaired.
 *
 * a run of no transfer (`other_id` null: paid out of what the npo owed) is
 * never touched. a payout that is no longer `settled` when the write reaches
 * it (a refund, a return) is left as it is.
 *
 * ## Order
 *
 * 1. deploy the release that carries migration 0081, which lets the table hold
 *    `bounced`, and the code that polls the transfers and reads the new types.
 * 2. check the first poll's results (the wise-returns cron's alerts and the
 *    npos it held).
 * 3. dry-run this job, read the list, then commit it.
 *
 * `--commit` refuses to run until the payouts `type_check` constraint admits
 * `bounced`, and every run says whether it does as its first line.
 *
 * ## Running
 *
 * env (a `--env-file` or the shell): `DATABASE_URL` only, the database to read
 * and write. the job opens its own connection and loads none of the app's env
 * (no `BASE_URL`, `APP_*` or payment-provider values). check it is the one you
 * mean before passing `--commit`.
 *
 * 1. dry run, the default: `bun --env-file=<env> jobs/payout-delivery-backfill.ts`.
 *    writes nothing. prints one json line per payout it would change
 *    (`payout_id`, `npo_id`, `settlement_id`, `state`, `from`, `to`, `amount`),
 *    then the npos a `bounced` run would put on hold, then a summary line.
 * 2. commit: the same command with `--commit`. one transaction per settlement,
 *    under the npo's grants-run lock. a rerun changes nothing it already did.
 * 3. verify: run the dry run again; it should list 0 payouts to change.
 *
 * run the dry run first and read the bounced and held lists: a `bounced` run
 * holds its npo's grants until a different account is approved, or Wise
 * delivers the transfer.
 */

export type Target = "processing" | "bounced";

/** what a `settled` payout of a run in `state` is now, null to leave it. age
 * plays no part: the poll reads every open run until Wise delivers or refunds
 * it, so a processing or bounced payout of any age moves on */
export function target_for(state: string): Target | null {
  // `settled` is the state written before wise's own were kept: delivered.
  // `cancelled` is a manual cancel ops recorded: history, no change
  if (DELIVERED_STATES.includes(state)) return null;
  if (
    ["returned", "awaiting_repair", "funds_refunded", CANCELLED].includes(state)
  ) {
    return null;
  }
  return state === "" || ON_PATH.includes(state) ? "processing" : "bounced";
}

export interface IChange {
  payout_id: string;
  npo_id: number;
  settlement_id: string;
  state: string;
  from: "settled";
  to: Target;
  amount: number;
}

export interface IOpts {
  commit: boolean;
}

export interface ISummary {
  to_change: number;
  changed: number;
  /** moved on since it was read, so left as it is */
  skipped: number;
  bounced_npos: number[];
}

export interface IDeps {
  /** the connection to read and write: the job builds its own, so it loads no app env */
  db: Db;
  log: (line: string) => void;
}

/** whether migration 0081 is applied: the payouts type check admits `bounced` */
export async function bounced_admitted(db: Db): Promise<boolean> {
  const res = await db.execute(
    sql`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'type_check' and conrelid = 'payouts'::regclass`
  );
  const rows = (Array.isArray(res) ? res : res.rows) as { def: string }[];
  return rows.some((r) => r.def.includes("'bounced'"));
}

export async function run(opts: IOpts, deps: IDeps): Promise<ISummary> {
  const { db } = deps;
  const admitted = await bounced_admitted(db);
  deps.log(
    admitted
      ? "payouts type_check admits 'bounced' (migration 0081 is applied)"
      : "payouts type_check does not admit 'bounced': migration 0081 is not applied, so deploy the PR that carries it before committing this job"
  );
  if (opts.commit && !admitted) {
    throw new Error(
      "refusing --commit: payouts type_check does not admit 'bounced' (migration 0081 not applied)"
    );
  }
  const sum: ISummary = {
    to_change: 0,
    changed: 0,
    skipped: 0,
    bounced_npos: [],
  };
  const runs = await db
    .select()
    .from(settlements)
    .where(
      and(
        isNotNull(settlements.other_id),
        isNotNull(settlements.npo_id),
        sql`${settlements.amount} > 0`,
        notInArray(settlements.status, [...DELIVERED_STATES])
      )
    )
    .orderBy(asc(settlements.date), asc(settlements.id));
  const bounced = new Set<number>();

  for (const s of runs) {
    const to = target_for(s.status);
    if (to === null) continue;
    const rows = await db
      .select({ id: payouts.id, amount: payouts.amount })
      .from(payouts)
      .where(and(eq(payouts.settled_id, s.id), eq(payouts.type, "settled")))
      .orderBy(asc(payouts.id));
    if (rows.length === 0) continue;
    for (const r of rows) {
      const change: IChange = {
        payout_id: r.id,
        npo_id: s.npo_id!,
        settlement_id: s.id,
        state: s.status,
        from: "settled",
        to,
        amount: r.amount,
      };
      deps.log(JSON.stringify(change));
    }
    sum.to_change += rows.length;
    if (to === "bounced") bounced.add(s.npo_id!);
    if (!opts.commit) continue;

    const moved = await db.transaction(async (tx) => {
      // the lock a grants run, a poll and a return take for this npo
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`grant_run:npo:${s.npo_id}`}, 0))`
      );
      // the poll may have stored a newer state since this run was read
      const [now_row] = await tx
        .select({ status: settlements.status })
        .from(settlements)
        .where(eq(settlements.id, s.id))
        .for("update");
      if (now_row?.status !== s.status) return 0;
      const hit = await tx
        .update(payouts)
        .set(
          to === "processing"
            ? { type: to, message: s.other_id, settled_date: null }
            : { type: to, message: null }
        )
        .where(
          and(
            eq(payouts.settled_id, s.id),
            eq(payouts.type, "settled"),
            inArray(
              payouts.id,
              rows.map((r) => r.id)
            )
          )
        )
        .returning({ id: payouts.id });
      return hit.length;
    });
    sum.changed += moved;
    sum.skipped += rows.length - moved;
  }

  sum.bounced_npos = [...bounced].sort((a, b) => a - b);
  deps.log(
    JSON.stringify({
      held_by_bounce: sum.bounced_npos,
      note: "these npos' grants are held while a run stays bounced",
    })
  );
  deps.log(
    `${opts.commit ? "commit" : "dry run"}: ${sum.to_change} to change, ${sum.changed} changed, ${sum.skipped} moved on since read, ${sum.bounced_npos.length} npos held by a bounce`
  );
  return sum;
}

if (import.meta.main) {
  const commit = process.argv.includes("--commit");
  // the database being read or written, by host only
  const host = URL.canParse(process.env.DATABASE_URL ?? "")
    ? new URL(process.env.DATABASE_URL!).host
    : "unparsed DATABASE_URL";
  console.info(`${commit ? "COMMIT" : "dry run"} against ${host}`);
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  neonConfig.webSocketConstructor = ws;
  // the job reads and writes only the payout tables, so it needs none of the
  // app's schema or env; `Db` is the app's type, which the job's queries fit
  const db = drizzle(new Pool({ connectionString: url })) as unknown as Db;
  await run({ commit }, { db, log: (l) => console.info(l) });
  process.exit(0);
}
