import { type ActionFunctionArgs, data } from "react-router";
import { safeParse } from "valibot";
import { admin_ctx } from "#/.server/auth";
import { redirectWithSuccess } from "#/.server/toast";
import type { IBalanceTx } from "@/balance-txs";
import { db } from "$/pg/db";
import { bal_tx_put } from "$/pg/queries/bal-tx";
import type { DbOrTx } from "$/pg/queries/helpers";
import { nav_log_append, nav_ltd } from "$/pg/queries/nav";
import { npo_balance_adj, npo_get_locked } from "$/pg/queries/npo";
import { type Schema, type Source, type SubmitFV, schema } from "./types";

type TRedirects = { [S in Source]: string };

/** the balances a transfer leaves, in dollars, as the dashboard reads them:
 * grants waiting for payout, savings, and what the investment units are worth */
export interface ITransferBals {
  cash: number;
  liq: number;
  lock: number;
}

export type TransferOutcome =
  | { refusal: string }
  | { source: Source; tx: IBalanceTx; bals: ITransferBals };

/** one transfer between savings and investments, shared by the dashboard
 * pages and the Partner API: the locked-row balance check, the same tx
 * rows and NAV log whatever surface asks. `conn` joins a caller's
 * transaction when one is handed in */
export async function transfer_core(
  id: number,
  input: SubmitFV,
  conn: DbOrTx = db
): Promise<TransferOutcome> {
  return conn.transaction(async (pg) => {
    const ltd = await nav_ltd(pg);
    const npo = await npo_get_locked(pg, id);
    const bal_liq = npo?.liq ?? 0;
    const bal_cash = npo?.cash ?? 0;
    const bal_lock_units = npo?.lock_units ?? 0;
    const { amount, source } = input ?? ({} as SubmitFV);
    const p = safeParse(schema, {
      amount,
      source,
      bals: {
        liq: bal_liq,
        lock: bal_lock_units * ltd.price,
      },
    } satisfies Schema);
    if (p.issues) return { refusal: p.issues[0].message };
    const fv = p.output;

    const timestamp = new Date().toISOString();
    const to_id = crypto.randomUUID();
    const from_id = crypto.randomUUID();

    interface Common extends Pick<
      IBalanceTx,
      "date_created" | "date_updated" | "npo_id"
    > {}
    const common: Common = {
      date_created: timestamp,
      date_updated: timestamp,
      npo_id: id,
    };

    const units = +fv.amount / ltd.price;
    if (fv.source === "lock") {
      const tx: IBalanceTx = {
        ...common,
        id: from_id,
        status: "pending",
        account: "lock",
        bal_begin: bal_lock_units,
        bal_end: bal_lock_units - units,
        amount: +fv.amount,
        amount_units: units,
        account_other_id: to_id,
        account_other: "liq",
        account_other_bal_begin: bal_liq,
        account_other_bal_end: bal_liq + +fv.amount,
      };
      await bal_tx_put(pg, tx);
      await npo_balance_adj(pg, id, { lock_units: -units });
      return {
        source: fv.source,
        tx,
        bals: {
          cash: bal_cash,
          liq: bal_liq,
          lock: (bal_lock_units - units) * ltd.price,
        },
      };
    }

    const tx: IBalanceTx = {
      ...common,
      id: from_id,
      status: "final",
      account: "liq",
      bal_begin: bal_liq,
      bal_end: bal_liq - +fv.amount,
      amount: +fv.amount,
      amount_units: +fv.amount,
      account_other_id: to_id,
      account_other: "lock",
      account_other_bal_begin: bal_lock_units,
      account_other_bal_end: bal_lock_units + units,
    };
    const lock_tx: IBalanceTx = {
      ...common,
      id: to_id,
      status: "final",
      account: "lock",
      bal_begin: bal_lock_units,
      bal_end: bal_lock_units + units,
      amount: +fv.amount,
      amount_units: units,
      account_other_id: from_id,
      account_other: "liq",
      account_other_bal_begin: bal_liq,
      account_other_bal_end: bal_liq - +fv.amount,
    };

    await bal_tx_put(pg, tx);
    await bal_tx_put(pg, lock_tx);
    await npo_balance_adj(pg, id, {
      liq: -+fv.amount,
      lock_units: units,
    });
    // new investments are allocated to cash portion and rebalanced later
    await nav_log_append(pg, {
      reason: `npo:${id} transfer allocation from liq to lock`,
      date: timestamp,
      cash_delta: +fv.amount,
      holder_deltas: [{ npo_id: id, units_delta: units }],
    });

    return {
      source: fv.source,
      tx,
      bals: {
        cash: bal_cash,
        liq: bal_liq - +fv.amount,
        lock: (bal_lock_units + units) * ltd.price,
      },
    };
  });
}

export const transfer_action =
  (redirects: TRedirects) => async (x: ActionFunctionArgs) => {
    const id = x.context.get(admin_ctx);

    const json = await x.request.json();
    const res = await transfer_core(id, json);
    if ("refusal" in res) return data({ error: res.refusal }, { status: 400 });

    return redirectWithSuccess(redirects[res.source], "Transfer submitted");
  };
