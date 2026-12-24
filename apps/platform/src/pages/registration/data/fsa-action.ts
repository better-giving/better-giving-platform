import { type ActionFunction, href, redirect } from "react-router";
import { safeParse } from "valibot";
import { get_session, to_auth } from "#/.server/auth";
import { gen_fsa_signing_url } from "#/.server/registration/gen-fsa-signing-url";
import {
  fsa_template_eid,
  is_2026_fsa_template,
} from "#/.server/registration/gen-fsa-signing-url/template";
import { reg_id_from_signer_eid } from "#/.server/registration/helpers";
import { sign_exit } from "#/pages/registration/data/step-loader";
import { roles } from "#/routes/_app.register.$reg_id._steps.1/constants";
import { resp } from "@/helpers/https";
import type { IFsaDocs, IFsaSigner, IReg } from "@/reg";
import { agreement_of } from "@/reg/agreement";
import { Progress } from "@/reg/progress";
import { fsa_docs_or_signer, open_docs, reg_id } from "@/reg/schema";
import { stripe as stripe_env } from "$/env";
import { reg_fsa_packet, reg_get } from "$/pg/queries/registration";

/** who signs, and over which answers: the row as it stands, with the
 * agreement form's answers on top when the form is what posted. undefined
 * when that leaves the agreement unanswered. */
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

const CHANGED = "This application changed. Reload and try again.";

/** what the signing pages post: the agreement's answers as json, or, as form
 * data, the signer eid of a packet the sign-result page wants reissued. */
export const action: ActionFunction = async ({ request, params, url }) => {
  const { user } = await get_session(request);
  if (!user) return to_auth(url);

  const is_json = request.headers.get("content-type") === "application/json";
  const form = is_json ? undefined : await request.formData();

  const p2 = safeParse(reg_id, params.reg_id);
  if (p2.issues) throw resp.status(400, p2.issues[0].message);
  const rid = p2.output;

  const reg = await reg_get(rid);
  if (!reg) throw resp.status(404, `registration not found: ${rid}`);
  if (reg.r_id !== user.email && user.role !== "admin") {
    throw resp.status(403);
  }

  const exit = sign_exit(reg);
  if (exit) return redirect(exit);
  const page = href("/register/:reg_id/sign", { reg_id: rid });

  const p1 = safeParse(
    fsa_docs_or_signer,
    form ? form.get("signer_eid")?.toString() : await request.json()
  );
  if (p1.issues) throw resp.status(400, p1.issues[0].message);
  const docs_or_eid = p1.output;
  if (!open_docs(reg).includes("fsa")) return redirect(page);

  let docs: IFsaDocs | undefined;
  if (typeof docs_or_eid !== "string") {
    const { o_registration_number, ...rest } = docs_or_eid;
    // the other types gave theirs in the application, and staff reviewed it
    docs =
      reg.o_type === "us-model-c" ? { ...rest, o_registration_number } : rest;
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
    // the retry has no form of its own: what is missing is on the signing page
    if (!docs) return redirect(page);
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

  /* the packet anvil just minted asserts the identity read above. one minted
   * for a row that changed or was rejected meanwhile is dropped rather than
   * recorded. */
  const packet = await reg_fsa_packet(rid, reg.updated_at, {
    ...docs,
    o_fsa_signing_url: signing_url,
    o_fsa_doc_eid: doc_eid,
    o_fsa_template_eid: template_eid,
  });
  if (!packet.won) {
    const moved = packet.row && sign_exit(packet.row);
    if (moved) return redirect(moved);
    throw resp.status(409, CHANGED);
  }

  return redirect(signing_url);
};
