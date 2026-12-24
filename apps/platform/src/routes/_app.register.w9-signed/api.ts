import { and, eq, sql } from "drizzle-orm";
import { type LoaderFunctionArgs, redirect } from "react-router";
import { to_auth } from "#/.server/auth";
import { weld_data_fn } from "#/.server/registration/weld-data";
import { reg_user } from "#/pages/registration/data/reg-user";
import { resp } from "@/helpers/https";
import { steps } from "@/reg/routes";
import { EDITABLE } from "@/reg/schema";
import { db } from "$/pg/db";
import { reg_by_w9_weld_eid, reg_update_from } from "$/pg/queries/registration";
import { registrations } from "$/pg/schema/registration";

const W9_SIGNED_FAILED = "We couldn't record the signed W-9. Try again later.";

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
  if (
    reg.o_type !== "us-model-c" ||
    !reg.status ||
    !EDITABLE.includes(reg.status) ||
    (!reg.fsa_released_at && !reg.o_w9_doc_eid)
  ) {
    throw resp.status(
      409,
      "This application isn't open for a W-9. Reopen it and try again."
    );
  }
  const back = `/register/${reg.id}/${steps.fs_details}`;

  try {
    const weld_data = await weld_data_fn(weld_data_eid);
    const { documentGroup, isAllComplete } = weld_data;
    // anvil can generate the documents before all signers finish.
    if (isAllComplete !== true || !documentGroup?.eid)
      throw resp.status(409, "W-9 not submitted");
    // a replacement needs another review. its own redirect may arrive twice.
    if (reg.o_w9_doc_eid === documentGroup.eid) return redirect(back);
    if (!reg.fsa_released_at)
      throw resp.status(
        409,
        "This application isn't open for a W-9. Reopen it and try again."
      );

    const saved = await reg_update_from(
      db,
      reg.id,
      EDITABLE,
      {
        o_w9_doc_eid: documentGroup.eid,
        ...(reg.o_w9_doc_eid && {
          fsa_review_requested_at: null,
          fsa_released_at: null,
        }),
        o_fsa_doc_eid: null,
        o_fsa_template_eid: null,
        o_fsa_signing_url: null,
        o_fsa_signed_doc_url: null,
      },
      and(
        eq(registrations.r_id, reg.r_id),
        eq(registrations.o_type, "us-model-c"),
        eq(registrations.fsa_released_at, reg.fsa_released_at),
        eq(registrations.o_w9_weld_eid, weld_data_eid),
        sql`${registrations.o_w9_doc_eid} is not distinct from ${reg.o_w9_doc_eid}`
      )
    );
    if (!saved.won) {
      const r = saved.row;
      if (
        r?.o_type !== "us-model-c" ||
        r.r_id !== reg.r_id ||
        !r.status ||
        !EDITABLE.includes(r.status) ||
        r.o_w9_weld_eid !== weld_data_eid ||
        r.o_w9_doc_eid !== documentGroup.eid
      ) {
        throw resp.status(
          409,
          "This application isn't open for a W-9. Reopen it and try again."
        );
      }
    }
  } catch (err) {
    if (err instanceof Response) throw err;
    console.error(err);
    throw resp.status(500, W9_SIGNED_FAILED);
  }

  return redirect(back);
};
