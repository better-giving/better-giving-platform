import { type LoaderFunctionArgs, redirect } from "react-router";
import { to_auth } from "#/.server/auth";
import { weld_data_fn } from "#/.server/registration/weld-data";
import { reg_user } from "#/pages/registration/data/reg-user";
import { steps } from "#/pages/registration/routes";
import { resp } from "@/helpers/https";
import { EDITABLE } from "@/reg/schema";
import { db } from "$/pg/db";
import { reg_by_w9_weld_eid, reg_update_from } from "$/pg/queries/registration";

/** where anvil sends a path b applicant after the `reg-w9` weld. the signed
 * document's eid is stored on the registration and the applicant goes back to
 * the project step, which shows the w-9 as signed. */
export const loader = async ({ request, url }: LoaderFunctionArgs) => {
  const ru = await reg_user(request, false);
  if (!ru) return to_auth(url);

  const weld_data_eid = url.searchParams.get("weldDataEid");
  if (!weld_data_eid) throw resp.status(400);

  // the eid comes back through a query string anyone can write, so it is a
  // claim. it counts only when it is the eid stored on a registration this
  // session owns, before anvil is asked anything about it.
  const reg = await reg_by_w9_weld_eid(weld_data_eid);
  if (!reg || reg.r_id !== ru.user.email) throw resp.status(403);

  const { documentGroup } = await weld_data_fn(weld_data_eid);
  // minted before the signer opened the form, so a match does not mean they
  // finished it
  if (!documentGroup?.eid) throw resp.status(409, "W-9 not submitted");

  const saved = await reg_update_from(db, reg.id, EDITABLE, {
    o_w9_doc_eid: documentGroup.eid,
  });
  if (!saved.won) throw resp.status(409, "application is not editable");

  return redirect(`/register/${reg.id}/${steps.fs_details}`);
};
