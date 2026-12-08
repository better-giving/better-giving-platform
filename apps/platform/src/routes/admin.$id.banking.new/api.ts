import { bank_code } from "emails";
import type { ActionFunction, LoaderFunction } from "react-router";
import * as v from "valibot";
import { admin_ctx, site_ctx, user_ctx } from "#/.server/auth";
import { redirectWithSuccess } from "#/.server/toast";
import { report_error } from "#/errors/report";
import { routes } from "#/pages/admin/routes";
import { new_bank as schema } from "@/banking/schema";
import { resp } from "@/helpers/https";
import { msg } from "@/queue";
import { is_form } from "@/site-pages";
import { FOREIGN_DOC, may_store_doc } from "$/doc-access";
import { enqueue } from "$/kit/queue";
import { db } from "$/pg/db";
import { bapp_get, bapp_put, npo_bapp_count } from "$/pg/queries/banking";

/** thrown inside the filing transaction to undo it: the code was not verified
 * or was already spent */
class NoCode extends Error {}
/** thrown inside the filing transaction to undo it: the row was already on
 * file, which saves nothing and so must not spend the code */
class NotFiled extends Error {}

const bank_action: ActionFunction = async (args) => {
  const payload = await args.request.json();
  const p = v.safeParse(schema, payload);
  if (p.issues) return resp.fail(400, p.issues[0].message);
  const x = p.output;
  // `npo_admin_mdlwr` vouches for the url's npo only; the body's id is the client's say-so
  const npo_id = args.context.get(admin_ctx);
  if (x.endowmentID !== npo_id)
    return resp.fail(
      403,
      "A payout method can only be added to your own nonprofit"
    );
  // a new application holds nothing yet, so only the member's own upload goes
  const statement = x.bankStatementFile.publicUrl;
  if (!may_store_doc(args.context.get(user_ctx).id, statement, undefined)) {
    return resp.fail(400, FOREIGN_DOC);
  }

  const count = await npo_bapp_count(npo_id);
  const row = {
    id: x.wiseRecipientID,
    npo_id,
    bank_summary: x.bankSummary,
    bank_statement_url: statement,
    rejection_reason: "",
    status: "under-review" as const,
    date_created: new Date().toISOString(),
  };
  const site = args.context.get(site_ctx);
  let filed = false;
  if (count < 10 && !site) filed = await bapp_put(db, row);
  if (count < 10 && site) {
    // a site session's code is spent with the save, in one transaction, and
    // never before it: a post refused on the way leaves the code valid, and
    // two posts racing for one code file one (the second finds it spent)
    const { consume_unlock } = await codes();
    try {
      filed = await db.transaction(async (tx) => {
        if (!(await consume_unlock(tx, site.id))) throw new NoCode();
        // a row already there is not a save: the code is given back
        if (!(await bapp_put(tx, row))) throw new NotFiled();
        return true;
      });
    } catch (err) {
      if (err instanceof NoCode) {
        return resp.fail(403, "Enter the code we emailed you first");
      }
      if (!(err instanceof NotFiled)) throw err;
    }
  }
  if (!filed) {
    const existing = await bapp_get(x.wiseRecipientID);
    if (!existing) return resp.fail(400, "Max 10 payout methods allowed");
    if (existing.npo_id !== npo_id) {
      return resp.fail(
        409,
        "This bank account is already registered to another nonprofit"
      );
    }
    if (existing.status === "rejected") {
      return resp.fail(
        409,
        "This bank account was rejected. Contact support, or use different account details."
      );
    }
    if (existing.status !== "under-review") {
      return resp.fail(409, "This bank account is already on file");
    }
    // a retried submit: its first try may have filed the row but failed to enqueue
  }
  // `banking.new_${npo_id}` dedupes, so a retry's second notice is collapsed
  await enqueue(msg("banking-new", { npo_id }));

  return redirectWithSuccess(
    `../${routes.banking}`,
    "Banking application submitted"
  );
};

// the code step's server half loads when it is used, not with the module: it
// holds node-only code (node:crypto, the mailer), and this file is also
// imported by browser-mode route tests that never reach it
const codes = () => import("$/site-auth/bank-code");

const mail_code = (to: string) => async (code: string) => {
  const { CODE_TTL_MS } = await codes();
  const { node, subject } = bank_code.template({
    code,
    expires_in: `${CODE_TTL_MS / 60_000} minutes`,
  });
  const { send_email_or_throw } = await import("$/email");
  await send_email_or_throw({ node, to: [to], subject });
};

/** what the page shows a person signed in through a site before the form: the
 * emailed code step, until a code has been entered. a person with a Better
 * Giving account never gets it. a first visit, or one after the last code
 * expired, sends a code on the spot (the thirty-second wait still applies) */
export const loader: LoaderFunction = async ({ context, request }) => {
  const site = context.get(site_ctx);
  if (!site) return { step: null };
  const { is_unlocked, read_finish, send_code, step_of } = await codes();
  // what the person was doing when a Set Default, a Delete or connecting Stripe
  // sent them here for the code: signed for this session, so only a post of
  // their own can have put it there. the page finishes it once the code is in
  const finish = read_finish(
    site.id,
    request ? new URL(request.url).searchParams.get("finish") : null
  );
  if (await is_unlocked(db, site.id)) return { step: null, finish };
  let step = await step_of(db, site.id);
  // only a person with no good code in hand is sent one: a wrong entry that
  // reruns this loader must not email a new code over the one they hold
  if (step.state === "ask" && !step.live) {
    // a failed send leaves the page up with "Send a new code" to press
    await send_code(db, {
      session_id: site.id,
      mail: mail_code(site.email),
    }).catch((err) => report_error(err, { where: "bank code send" }));
    step = await step_of(db, site.id);
  }
  return { step: { ...step, email: site.email }, finish };
};

/** the code step's two actions, posted as a form to this same page: send a
 * new code, or check one. the bank submit itself is JSON and is refused by the
 * layout unless a code was just verified */
const code_action: ActionFunction = async ({ request, context }) => {
  const site = context.get(site_ctx);
  if (!site) return resp.fail(403, "A code is only for a site sign-in");
  const form = await request.formData();
  const { send_code, verify_code } = await codes();
  if (form.get("intent") === "send") {
    return send_code(db, {
      session_id: site.id,
      mail: mail_code(site.email),
    }).catch((err) => {
      report_error(err, { where: "bank code send" });
      return { sent: false, failed: true, wait_s: 0 };
    });
  }
  const verified = await verify_code(db, {
    session_id: site.id,
    code: String(form.get("code") ?? ""),
  });
  // an expired code is replaced at once, as the page says
  if (verified.state === "expired") {
    const sent = await send_code(db, {
      session_id: site.id,
      mail: mail_code(site.email),
    }).catch((err) => {
      report_error(err, { where: "bank code resend" });
      return null;
    });
    return sent
      ? { ...verified, wait_s: sent.wait_s }
      : { ...verified, failed: true, wait_s: 0 };
  }
  return verified;
};

export const action: ActionFunction = (args) =>
  is_form(args.request) ? code_action(args) : bank_action(args);
