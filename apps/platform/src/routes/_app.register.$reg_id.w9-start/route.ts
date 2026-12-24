import { and, eq, sql } from "drizzle-orm";
import { type ActionFunctionArgs, redirect } from "react-router";
import { safeParse } from "valibot";
import { to_auth } from "#/.server/auth";
import { weld_data_create, weld_fn } from "#/.server/registration/weld-data";
import { reg_user } from "#/pages/registration/data/reg-user";
import { resp } from "@/helpers/https";
import { EDITABLE, reg_id } from "@/reg/schema";
import { db } from "$/pg/db";
import { reg_get, reg_update_from } from "$/pg/queries/registration";
import { registrations } from "$/pg/schema/registration";

/** the w-9 weld a path b applicant signs. a literal, never read off the
 * request. anvil sends the signer from it to `/register/w9-signed`. */
const REG_W9_WELD = "reg-w9";

const W9_START_FAILED = "We couldn't open the W-9. Try again later.";

/** mints a w-9 submission for the applicant and sends them to it. the minted
 * eid is stored on the registration before the signer can reach the form, so
 * `/register/w9-signed` has something to match the eid anvil hands back
 * against. the applicant's own `user.w_form` is never touched. */
export const action = async ({ request, params, url }: ActionFunctionArgs) => {
  const ru = await reg_user(request, false);
  if (!ru) return to_auth(url);

  const p = safeParse(reg_id, params.reg_id);
  if (p.issues) throw resp.status(400, p.issues[0].message);
  const reg = await reg_get(p.output);
  if (!reg) throw resp.status(404);
  // the w-9 is signed by the applicant; staff never sign one in their name
  if (reg.r_id !== ru.user.email) throw resp.status(403);
  if (reg.o_type !== "us-model-c") throw resp.status(400, "no w-9 to sign");
  if (!reg.status || !EDITABLE.includes(reg.status) || !reg.fsa_released_at) {
    throw resp.status(
      409,
      "This application isn't open for a W-9. Reopen it and try again."
    );
  }

  let continue_url: string;
  try {
    const weld = await weld_fn(REG_W9_WELD);
    const weld_data = await weld_data_create(weld.eid);
    const saved = await reg_update_from(
      db,
      reg.id,
      EDITABLE,
      {
        o_w9_weld_eid: weld_data.eid,
      },
      and(
        eq(registrations.r_id, reg.r_id),
        eq(registrations.o_type, "us-model-c"),
        eq(registrations.fsa_released_at, reg.fsa_released_at),
        sql`${registrations.o_w9_weld_eid} is not distinct from ${reg.o_w9_weld_eid ?? null}`
      )
    );
    if (!saved.won)
      throw resp.status(
        409,
        "This application isn't open for a W-9. Reopen it and try again."
      );
    continue_url = weld_data.continueURL;
  } catch (err) {
    if (err instanceof Response) throw err;
    console.error(err);
    return resp.fail(502, W9_START_FAILED);
  }

  return redirect(continue_url);
};
