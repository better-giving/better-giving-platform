import { and, eq, isNotNull } from "drizzle-orm";
import { type ActionFunctionArgs, redirect } from "react-router";
import { safeParse } from "valibot";
import { get_session, to_auth } from "#/.server/auth";
import { dataWithSuccess } from "#/.server/toast";
import { wizard_exit } from "#/pages/registration/data/step-loader";
import { resp } from "@/helpers/https";
import { msg } from "@/queue";
import { Progress } from "@/reg/progress";
import { routes } from "@/reg/routes";
import {
  EDITABLE,
  type IReg,
  is_wired,
  needs_us_choice,
  reg_id,
} from "@/reg/schema";
import { enqueue, in_dedupe_window } from "$/kit/queue";
import { db } from "$/pg/db";
import {
  reg_get,
  reg_update_from,
  type TRegAttrs,
  type TRegCas,
} from "$/pg/queries/registration";
import { registrations } from "$/pg/schema/registration";
import { held_elsewhere, lock_acct } from "$/stripe-connect/target";

export const submit_action = async ({
  request,
  params,
  url,
}: ActionFunctionArgs) => {
  const { user } = await get_session(request);
  if (!user) return to_auth(url);

  const p = safeParse(reg_id, params.reg_id);
  if (p.issues) throw resp.status(400, p.issues[0].message);
  const id = p.output;
  const reg = await reg_get(id);

  if (!reg) throw resp.status(404, `reg:${id} not found`);
  // before readiness: why it can't submit names the nonprofit's stripe standing
  if (user.email !== reg.r_id && user.role !== "admin") {
    throw resp.status(403);
  }

  // the summary has no error of its own for this: the choice is a page away
  if (needs_us_choice(reg)) return redirect(`../${routes.identity}`);

  const prog = new Progress(reg);
  const r = prog.banking;
  if (!r) return resp.fail(400, not_ready(reg, prog));

  //reset previous review
  const to_review = { status: "02", status_rejected_reason: null } as const;
  const payout_guard = is_wired(reg)
    ? and(
        eq(registrations.payout_method, "manual_wire"),
        isNotNull(registrations.wire_confirmed_at)
      )
    : eq(registrations.payout_method, reg.payout_method);
  const acct = r.o_stripe_account_id;
  const res = acct
    ? await submit_holding(r.id, acct, to_review, payout_guard)
    : await reg_update_from(db, r.id, EDITABLE, to_review, payout_guard);
  if ("refusal" in res) return resp.fail(409, res.refusal);
  const { won, row } = res;
  // in review on a miss too: an earlier press committed this submit. inside
  // qstash's dedupe window its message is enqueued again under the same key,
  // which reaches the queue only if the first enqueue never did. past the
  // window the press answers submitted and enqueues nothing, since the same
  // key would send again.
  if (row?.status !== "02") {
    const exit = row && wizard_exit(row, 5);
    if (exit) return redirect(exit);
    return resp.fail(
      409,
      "This application changed while it was being submitted. Reload the page to see where it stands."
    );
  }
  if (in_dedupe_window(row.updated_at)) {
    await enqueue(msg("reg-updated", row));
  }

  return dataWithSuccess(
    // a resubmit after rejection, or a press another one beat, is no new signup
    { first: won && reg.status !== "04" },
    "Your application has been submitted. We will get back to you soon!"
  );
};

/** why `reg` can't submit, in the applicant's words */
const not_ready = (reg: IReg, prog: Progress) => {
  if (prog.step < 4)
    return "An earlier step isn't complete. Reload the page to finish it, then submit again.";
  if (is_wired(reg)) {
    return "Your bank details aren't confirmed. Confirm them in the banking step, then submit again.";
  }
  if (!prog.stripe_eligible) {
    return "Stripe isn't available to this nonprofit, so it needs a bank account. Add one to submit.";
  }
  return "You need a bank account or a Stripe account to get paid. Add one to submit.";
};

/** the submit of a registration holding `acct`, under the claim lock, or the
 * applicant's reason it could not be — nothing is written in that case. a claim
 * elsewhere skips a rejected holder in `held_elsewhere`, and its
 * `release_rejected` skips one already back in review, so a resubmit racing
 * that claim would leave both holding the account: only the resubmit, holding
 * the same lock, can see the other claim and refuse */
const submit_holding = (
  id: string,
  acct: string,
  attrs: TRegAttrs,
  payout_guard: ReturnType<typeof and> | ReturnType<typeof eq>
): Promise<TRegCas | { refusal: string }> =>
  db.transaction(async (tx) => {
    await lock_acct(tx, acct);
    if (await held_elsewhere(acct, { kind: "reg", reg_id: id }, tx)) {
      return {
        refusal:
          "This Stripe account is now connected elsewhere on Better Giving. Connect a different account or add a bank account, then submit again.",
      };
    }
    const res = await reg_update_from(
      tx,
      id,
      EDITABLE,
      attrs,
      and(eq(registrations.o_stripe_account_id, acct), payout_guard)
    );
    // still editable, so the account moved off this row since it was read
    if (!res.won && res.row?.status && EDITABLE.includes(res.row.status)) {
      return {
        refusal:
          "Your banking details changed while you were submitting. Check them and submit again.",
      };
    }
    return res;
  });
