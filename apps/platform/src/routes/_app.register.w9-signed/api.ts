import { and, eq } from "drizzle-orm";
import { href, type LoaderFunctionArgs, redirect } from "react-router";
import { to_auth } from "#/.server/auth";
import { weld_data_fn } from "#/.server/registration/weld-data";
import { reg_user } from "#/pages/registration/data/reg-user";
import { resp } from "@/helpers/https";
import { msg } from "@/queue";
import { enqueue } from "$/kit/queue";
import { db } from "$/pg/db";
import {
  reg_by_w9_weld_eid,
  reg_update_from,
  w9_open,
} from "$/pg/queries/registration";
import { registrations } from "$/pg/schema/registration";

const W9_SIGNED_FAILED = "We couldn't record the signed W-9. Try again later.";

/** where anvil sends a path b applicant after the `reg-w9` weld. the signed
 * document's eid is stored on the registration and the applicant goes back to
 * the signing page, which shows the agreement if staff sent it and the
 * application's status if not. */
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
  const back = href("/register/:reg_id/sign", { reg_id: reg.id });

  try {
    const weld_data = await weld_data_fn(weld_data_eid);
    const { documentGroup, isAllComplete } = weld_data;
    // anvil can generate the documents before all signers finish.
    if (isAllComplete !== true || !documentGroup?.eid)
      throw resp.status(409, "W-9 not submitted");
    // its own redirect may arrive twice
    if (reg.o_w9_doc_eid === documentGroup.eid) return redirect(back);

    const saved = await reg_update_from(
      db,
      reg.id,
      ["02"],
      { o_w9_doc_eid: documentGroup.eid },
      and(
        w9_open,
        eq(registrations.r_id, reg.r_id),
        eq(registrations.o_w9_weld_eid, weld_data_eid)
      )
    );
    if (!saved.won && saved.row?.o_w9_doc_eid !== documentGroup.eid) {
      throw resp.status(
        409,
        "This application isn't open for a W-9. Reopen it and try again."
      );
    }
    if (saved.won) await enqueue(msg("reg-updated", saved.row));
  } catch (err) {
    if (err instanceof Response) throw err;
    console.error(err);
    throw resp.status(500, W9_SIGNED_FAILED);
  }

  return redirect(back);
};
