import type { LoaderFunction } from "react-router";
import { get_session } from "#/.server/auth";
import { resp } from "@/helpers/https";
import { download_documents } from "$/kit/anvil";
import {
  is_fsa_doc_eid,
  reg_owner_by_w9_doc_eid,
} from "$/pg/queries/registration";
import { user_by_w_form } from "$/pg/queries/user";

export const loader: LoaderFunction = async ({ request, params: { eid } }) => {
  if (!eid) return new Response("missing doc eid", { status: 404 });

  // two document kinds come through one route and the eid alone doesn't say
  // which. anvil exposes no query that resolves a document-group eid — there
  // is no `documentGroup(eid:)` root field, only `etchPacket` and `weldData`
  // keyed by their own eids — so the kind can only be recognised from what we
  // stored ourselves, and the direction of that recognition is what decides
  // who a stranger's eid is served to.
  //
  // so the agreement is the half identified positively. it is the half that
  // has to stay open: its download link is emailed to a registrant who very
  // likely has no session and may be on another device. everything else —
  // a w-9, or an eid we hold no record of at all — needs its owner, because a
  // signed w-9 carries the signer's tin, legal name and address and `w_form`
  // holds one eid per user: sign a second form and the first is orphaned,
  // recorded nowhere, and indistinguishable from an eid we never issued.
  // identifying the *w-9* positively would hand every one of those to anyone
  // holding the eid, forever.
  //
  // recognition has to beat the redirect. anvil sends the signer to the
  // success page in parallel with its etch-complete webhook, so a record
  // written by that webhook is not there yet when the page's download link is
  // clicked. `registrations.o_fsa_doc_eid` is stamped when the packet is
  // CREATED, which is strictly before both.
  //
  // registration w-9s are available to applicants and reviewing staff.
  // personal tax forms require a matching user record.
  let filename = "bettergiving-fs-ga.zip";
  if (!(await is_fsa_doc_eid(eid))) {
    const { user } = await get_session(request);
    const reg_owner = await reg_owner_by_w9_doc_eid(eid);
    if (reg_owner) filename = "bettergiving-w9.zip";
    const owner = reg_owner ? undefined : await user_by_w_form(eid);
    // email, not id: it is the only key both sides expose (`IUserDb` has no
    // `id`), and better-auth's `user.email` is notNull + unique, so it pins
    // exactly one row the way the primary key would. both values are read
    // back off that same row, so this is never a normalization comparison.
    const allowed = reg_owner
      ? !!user && (user.email === reg_owner || user.role === "admin")
      : !!owner && user?.email === owner.email;
    if (!allowed) {
      // a download, not a page — bounce rather than redirect to login
      return resp.status(403, "not your document");
    }
  }

  const doc = await download_documents(eid);
  if (!doc.ok) {
    return resp.status(
      doc.status,
      "We couldn't download this document. Try again in a few minutes."
    );
  }

  return new Response(doc.body, {
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${filename}"`,
      // tax forms contain taxpayer ids. downloads stay out of shared and disk caches.
      "cache-control": "private, no-store",
      vary: "cookie",
    },
  });
};
