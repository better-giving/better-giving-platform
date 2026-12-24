import { type ActionFunction, href, redirect } from "react-router";
import { literal, object, picklist, safeParse, variant } from "valibot";
import { user_ctx } from "#/.server/auth";
import { fsa_template_eid } from "#/.server/registration/gen-fsa-signing-url/template";
import { current_version } from "#/pages/registration/data/step-loader";
import { review_get } from "#/routes/platform.applications_.$id/api";
import { lost_payout } from "#/routes/platform.applications_.$id/approvable";
import { resp } from "@/helpers/https";
import { msg } from "@/queue";
import { Progress } from "@/reg/progress";
import { all_signed, type IReg, reg_id, sign_docs } from "@/reg/schema";
import { $ } from "@/schemas";
import { stripe as stripe_env } from "$/env";
import { enqueue, in_dedupe_window } from "$/kit/queue";
import { db } from "$/pg/db";
import {
  nothing_signed,
  reg_get,
  reg_update_from,
} from "$/pg/queries/registration";
import type { Route } from "./+types/route";
import { announce_approval, npo_new } from "./npo-new";

export { ErrorModal as ErrorBoundary } from "#/components/error";
export { default } from "./prompt";

const approval = object({ type: literal("approved") });
const rejection = object({
  type: literal("rejected"),
  reason: $,
});
const send = object({
  type: picklist(["send-w9", "send-fsa"]),
  updated_at: $,
});
export const schema = variant("type", [approval, rejection, send]);

/** the document a send verdict names, while its application still needs it
 * signed */
const doc_to_send = (reg: IReg, verdict: string) =>
  reg.status === "02"
    ? sign_docs(reg).find((d) => `send-${d.doc}` === verdict && !d.signed_url)
    : undefined;

/** direct links require the same review state as the action: a document is
 * sent until it is signed, and approval waits for all of them */
export const loader = async (args: Route.LoaderArgs) => {
  const verdict = args.params.verdict;
  if (verdict === "rejected") return null;
  const { approvable, reg } = await review_get(args.params.id);
  const is_open =
    verdict === "approved" ? all_signed(reg) : doc_to_send(reg, verdict);
  if (!approvable || reg.status !== "02" || !is_open) {
    throw redirect(
      `${href("/platform/applications/:id", { id: args.params.id })}${new URL(args.request.url).search}`
    );
  }
  return verdict === "send-fsa"
    ? { template_ready: !!fsa_template_eid(reg.o_type) }
    : null;
};

export const action: ActionFunction = async ({ request, params, context }) => {
  const fv: { reason?: string; updated_at?: string } | null | undefined =
    await request.json().catch(() => undefined);
  if (!fv) throw resp.status(400, "invalid body");

  const p1 = safeParse(reg_id, params.id);
  if (p1.issues) throw resp.status(400, p1.issues[0].message);
  const id = p1.output;
  // the list's view, carried on to the success page and its way back
  const success = `../success${new URL(request.url).search}`;
  const p2 = safeParse(schema, {
    type: params.verdict,
    reason: fv.reason ?? "",
    updated_at: fv.updated_at,
  });
  if (p2.issues) throw resp.status(400, p2.issues[0].message);
  const verdict = p2.output;

  const reg = await reg_get(id);
  if (!reg) throw new Response("Registration not found", { status: 404 });

  const routing_on = stripe_env.connect_routing;
  if (verdict.type === "send-w9" || verdict.type === "send-fsa") {
    // a second send mails the link again and keeps what the applicant answered
    const doc = doc_to_send(reg, verdict.type)?.doc;
    if (
      !doc ||
      !new Progress(reg, routing_on).banking_with(routing_on) ||
      reg.updated_at !== verdict.updated_at
    ) {
      throw resp.status(
        409,
        "Reopen the application and review its latest answers."
      );
    }
    if (doc === "fsa" && !fsa_template_eid(reg.o_type)) {
      throw resp.status(409, "The agreement template is not ready.");
    }
    const now = new Date().toISOString();
    const { won, row } = await reg_update_from(
      db,
      id,
      ["02"],
      doc === "w9" ? { w9_sent_at: now } : { fsa_released_at: now },
      current_version(reg)
    );
    if (!won) {
      throw resp.status(
        409,
        "The application changed during review. Reopen it and review its latest answers."
      );
    }
    // the mail goes out only while the row still holds the time it carries
    const sent_at = (doc === "w9" ? row.w9_sent_at : row.fsa_released_at)!;
    await enqueue(msg("reg-doc-sent", { id, doc, sent_at }));
    return redirect(success);
  }

  // a row already at this verdict's status is a repeat of it: a retry after
  // its response or enqueue was lost, or a stale prompt. inside qstash's dedupe
  // window it is announced again under the same keys; past it, it answers
  // success and enqueues nothing.
  const settled = verdict.type === "approved" ? "03" : "04";
  if (reg.status !== "02" && reg.status !== settled) {
    throw resp.status(
      409,
      `registration not in review, curr status:${reg.status}`
    );
  }

  if (verdict.type === "rejected") {
    const { row } = await reg_update_from(db, id, ["02"], {
      status: "04",
      status_rejected_reason: verdict.reason,
      // the next submit is reviewed, and signed, from the start
      ...nothing_signed,
    });
    // a re-reject repeats the stored reason, or it is a second verdict
    if (row?.status !== "04" || row.status_rejected_reason !== verdict.reason) {
      throw resp.status(409, "registration not in review");
    }
    if (in_dedupe_window(row.updated_at)) {
      await enqueue(msg("reg-updated", row));
    }
    return redirect(success);
  }
  if (reg.status === "03") {
    console.info("NPO approved:", await announce_approval(reg));
    return redirect(success);
  }

  if (!all_signed(reg)) {
    throw resp.status(
      409,
      "The applicant hasn't signed every document this application needs."
    );
  }
  if (lost_payout(reg)) {
    throw resp.status(
      400,
      "The applicant's Stripe account was disconnected and no bank is on file. Reject the application so they can add one."
    );
  }
  const r = new Progress(reg, routing_on).banking_with(routing_on);
  if (!r) throw resp.status(400, "registration has incomplete steps");
  let actor: string | undefined;
  try {
    actor = context.get(user_ctx)?.email;
  } catch {
    // unit tests that omit user_ctx from a stubbed context
  }
  const npo = await npo_new(r, actor);
  console.info("NPO approved:", npo);
  return redirect(success);
};
