import { type ActionFunction, href, redirect } from "react-router";
import { safeParse } from "valibot";
import { get_session, to_auth } from "#/.server/auth";
import { gen_fsa_signing_url } from "#/.server/registration/gen-fsa-signing-url";
import {
  fsa_template_eid,
  is_2026_fsa_template,
} from "#/.server/registration/gen-fsa-signing-url/template";
import { reg_id_from_signer_eid } from "#/.server/registration/helpers";
import {
  current_version,
  wizard_exit,
} from "#/pages/registration/data/step-loader";
import { roles } from "#/routes/_app.register.$reg_id._steps.1/constants";
import { resp } from "@/helpers/https";
import { msg } from "@/queue";
import type { IFsaSigner, IReg } from "@/reg";
import { agreement_of } from "@/reg/agreement";
import { Progress } from "@/reg/progress";
import {
  awaiting_fsa_review,
  EDITABLE,
  fs_details_type,
  fsa_docs_or_signer,
  type IFsaDocs,
  needs_us_choice,
  reg_id,
  same_w9_payee,
} from "@/reg/schema";
import { FOREIGN_DOC, may_store_doc } from "$/doc-access";
import { stripe as stripe_env } from "$/env";
import { enqueue } from "$/kit/queue";
import { db } from "$/pg/db";
import {
  reg_fsa_packet,
  reg_get,
  reg_update_from,
} from "$/pg/queries/registration";

/** who signs, and over which answers: the row as it stands, with the
 * agreement form's answers on top when the form is what posted. undefined
 * when that leaves the agreement step unanswered. */
const signer_of = (
  reg: IReg,
  docs: IFsaDocs | undefined
): IFsaSigner | undefined => {
  const merged: IReg = { ...reg, ...docs };
  const prog = new Progress(merged, stripe_env.connect_routing);
  const r = prog.docs_fsa;
  if (!r) return undefined;
  return {
    first_name: r.r_first_name,
    last_name: r.r_last_name,
    email: reg.r_id,
    // printed as the signer's title on the agreement
    role:
      r.r_org_role === "other"
        ? (r.r_org_role_other ?? "")
        : roles[r.r_org_role],
    org_hq_country: r.o_hq_country,
    agreement: agreement_of(merged),
  };
};

/** every attachment a answer the 2026 template fills field by field */
const attachment_answered = (signer: IFsaSigner): boolean => {
  const a = signer.agreement;
  return [
    a.project_name,
    a.project_purpose,
    a.project_activities,
    a.project_locations,
    a.project_public_results,
  ].every((v) => v.trim().length > 0);
};

const same_answers = (
  reg: Partial<Record<keyof IFsaDocs, string | null>>,
  docs: IFsaDocs
) =>
  (Object.keys(docs) as (keyof IFsaDocs)[]).every(
    (key) => (reg[key] ?? "") === (docs[key] ?? "")
  );

const request_review = async (reg: IReg, docs: IFsaDocs) => {
  const back = `${href("/register/:reg_id", { reg_id: reg.id })}/3`;
  if (
    awaiting_fsa_review(reg) &&
    same_answers(reg, docs) &&
    !reg.o_fsa_doc_eid &&
    !reg.o_fsa_signing_url &&
    !reg.o_fsa_signed_doc_url
  ) {
    // a retry after a failed enqueue must use the original queue dedupe key.
    if (!reg.fsa_alerted_at) await enqueue(msg("reg-updated", reg));
    return redirect(back);
  }
  const { won, row } = await reg_update_from(
    db,
    reg.id,
    EDITABLE,
    {
      ...docs,
      status: "01",
      fsa_review_requested_at: new Date().toISOString(),
      fsa_released_at: null,
      o_w9_weld_eid: null,
      o_fsa_signing_url: null,
      o_fsa_signed_doc_url: null,
      o_fsa_doc_eid: null,
      o_fsa_template_eid: null,
      ...(!same_w9_payee(reg, { ...reg, ...docs }) && { o_w9_doc_eid: null }),
    },
    current_version(reg)
  );
  if (!row) throw resp.status(409, "This application is no longer available.");
  if (!won) {
    const exit = wizard_exit(row, 3);
    if (exit) return redirect(exit);
    if (
      row.o_type !== reg.o_type ||
      !row.fsa_review_requested_at ||
      row.fsa_released_at ||
      !same_answers(row, docs)
    ) {
      throw resp.status(409, "This application changed. Reload and try again.");
    }
  }
  if (won || !row.fsa_alerted_at) await enqueue(msg("reg-updated", row));
  return redirect(back);
};

/** the step 3 documentation form and the sign-result page's retry both post
 * here: the first with the documents as json, the second with the signer eid
 * of a packet it wants reissued. */
export const action: ActionFunction = async ({ request, params, url }) => {
  const { user } = await get_session(request);
  if (!user) return to_auth(url);

  const content_type = request.headers.get("content-type");
  const payload =
    content_type === "application/json"
      ? await request.json()
      : await request.formData().then((fv) => fv.get("signer_eid")?.toString());

  const p1 = safeParse(fsa_docs_or_signer, payload);
  if (p1.issues) throw resp.status(400, p1.issues[0].message);
  const docs_or_eid = p1.output;

  const p2 = safeParse(reg_id, params.reg_id);
  if (p2.issues) throw resp.status(400, p2.issues[0].message);
  const rid = p2.output;

  const reg = await reg_get(rid);
  if (!reg) throw resp.status(404, `registration not found: ${rid}`);
  if (reg.r_id !== user.email && user.role !== "admin") {
    throw resp.status(403);
  }
  if (typeof docs_or_eid !== "string") {
    const { o_proof_of_reg: por, r_proof_of_identity: poi } = docs_or_eid;
    const own =
      (por == null || may_store_doc(user.id, por, reg.o_proof_of_reg)) &&
      (poi == null || may_store_doc(user.id, poi, reg.r_proof_of_identity));
    if (!own) throw resp.status(400, FOREIGN_DOC);
  }

  // a packet for an application in review or approved is one nobody should be
  // signing. the packet write re-checks it.
  const exit = wizard_exit(reg, 3);
  if (exit) return redirect(exit);
  if (needs_us_choice(reg)) {
    return redirect(href("/register/:reg_id/identity", { reg_id: rid }));
  }
  const docs = typeof docs_or_eid === "string" ? undefined : docs_or_eid;
  if (
    fs_details_type(reg.o_type) &&
    (!reg.fsa_released_at || (docs && !same_answers(reg, docs)))
  ) {
    if (!docs)
      return redirect(`${href("/register/:reg_id", { reg_id: rid })}/3`);
    // saving closes signing, so the W-9 a released project signs isn't due yet
    if (!signer_of({ ...reg, fsa_released_at: null }, docs))
      throw resp.status(400, "Answer every question on the agreement.");
    return request_review(reg, docs);
  }
  const template_eid = fsa_template_eid(reg.o_type);
  if (!template_eid)
    throw resp.status(
      409,
      "The agreement isn't ready to sign yet. Try again later."
    );
  const signer = signer_of(reg, docs);
  if (
    !signer ||
    (is_2026_fsa_template(template_eid) && !attachment_answered(signer))
  ) {
    // the retry has no form of its own: the missing answers are on step 3
    if (typeof docs_or_eid === "string") {
      return redirect(`${href("/register/:reg_id", { reg_id: rid })}/3`);
    }
    throw resp.status(
      400,
      "Answer every question on the agreement, then sign."
    );
  }

  if (
    typeof docs_or_eid === "string" &&
    (await reg_id_from_signer_eid(docs_or_eid)) !== rid
  ) {
    throw resp.status(403);
  }
  const from = new URL(url);
  from.pathname = href("/register/:reg_id/sign-result", { reg_id: rid });
  from.search = "";
  const { url: signing_url, doc_eid } = await gen_fsa_signing_url(
    rid,
    signer,
    from.toString(),
    template_eid
  );

  /* the packet anvil just minted asserts the identity read above. a reset
   * committing while it was being minted leaves the row carrying a different
   * one, so the packet is dropped rather than recorded; so is one for a row
   * submitted meanwhile, which goes where the step loader would send it. */
  const packet = await reg_fsa_packet(rid, reg.updated_at, {
    ...(typeof docs_or_eid === "string" ? {} : docs_or_eid),
    o_fsa_signing_url: signing_url,
    o_fsa_doc_eid: doc_eid,
    // an international applicant keeps the agreement they signed until the new
    // one is
    ...(fs_details_type(reg.o_type) && { o_fsa_signed_doc_url: null }),
    o_fsa_template_eid: template_eid,
  });
  if (!packet.won) {
    const moved = packet.row && wizard_exit(packet.row, 3);
    if (moved) return redirect(moved);
    throw resp.status(409, "application changed while signing");
  }

  await enqueue(msg("reg-updated", packet.row));

  return redirect(signing_url);
};
