import { and } from "drizzle-orm";
import { href, redirect } from "react-router";
import { safeParse } from "valibot";
import { to_auth } from "#/.server/auth";
import { fsa_template_eid } from "#/.server/registration/gen-fsa-signing-url/template";
import {
  weld_data_create,
  weld_data_fn,
  weld_fn,
} from "#/.server/registration/weld-data";
import { reg_user } from "#/pages/registration/data/reg-user";
import {
  current_version,
  sign_exit,
} from "#/pages/registration/data/step-loader";
import { report_error } from "@/errors/report";
import { resp } from "@/helpers/https";
import type { IReg } from "@/reg";
import { open_docs, reg_id } from "@/reg/schema";
import { db } from "$/pg/db";
import { reg_get, reg_update_from, w9_open } from "$/pg/queries/registration";
import type { Route } from "./+types/route";

export { action } from "#/pages/registration/data/fsa-action";

/** the w-9 weld a path b applicant signs. a literal, never read off the
 * request. anvil sends the signer from it to `/register/w9-signed`. */
const REG_W9_WELD = "reg-w9";

/** the form this applicant already started, so coming back to it keeps what
 * they typed and the eid their other tab returns with */
const started_w9 = async (weld_data_eid: string) => {
  const w9 = await weld_data_fn(weld_data_eid);
  // finished at anvil, but the return trip that records it never landed
  if (w9.isAllComplete) {
    const q = new URLSearchParams({ weldDataEid: weld_data_eid });
    return `${href("/register/w9-signed")}?${q}`;
  }
  return w9.isExpired ? undefined : w9.continueURL;
};

/** sends the applicant to their w-9 at anvil. the minted eid is stored before
 * the signer can reach the form, so `/register/w9-signed` has something to
 * match the eid anvil hands back against. the applicant's own `user.w_form` is
 * never touched. */
const open_w9 = async (reg: IReg): Promise<Response> => {
  try {
    const started = reg.o_w9_weld_eid && (await started_w9(reg.o_w9_weld_eid));
    if (started) return redirect(started);

    const weld = await weld_fn(REG_W9_WELD).then((w) =>
      weld_data_create(w.eid)
    );
    const { won, row } = await reg_update_from(
      db,
      reg.id,
      ["02"],
      { o_w9_weld_eid: weld.eid },
      and(w9_open, current_version(reg))
    );
    if (won) return redirect(weld.continueURL);
    // the row moved meanwhile: to its summary if nothing is left to sign, or
    // here again to read the new row
    return redirect(
      (row && sign_exit(row)) ??
        href("/register/:reg_id/sign", { reg_id: reg.id })
    );
  } catch (err) {
    report_error(err, { reg_id: reg.id, during: "w-9 start" });
    // the page a 500 draws offers to try again
    throw resp.status(500, "We couldn't open the W-9. Try again later.");
  }
};

/** opens the documents staff sent for signing, one at a time, until they are
 * signed. their emails link here. the w-9 holds its own questions, so it opens
 * at anvil right away; the agreement's are asked on this page. */
export const loader = async ({ params, request, url }: Route.LoaderArgs) => {
  const ru = await reg_user(request, false);
  if (!ru) return to_auth(url);
  const p = safeParse(reg_id, params.reg_id);
  if (p.issues) throw resp.status(400, p.issues[0].message);
  const reg = await reg_get(p.output);
  if (!reg) throw resp.status(404);
  if (reg.r_id !== ru.user.email && ru.user.role !== "admin") {
    throw resp.status(403);
  }
  const exit = sign_exit(reg);
  if (exit) return redirect(exit);

  if (open_docs(reg)[0] === "w9") {
    // the applicant signs the w-9; staff never sign one in their name
    if (reg.r_id !== ru.user.email) throw resp.status(403);
    return open_w9(reg);
  }

  // a packet cast from another template isn't resumed: without its link, Sign
  // asks for a packet of the current agreement
  const is_current = reg.o_fsa_template_eid === fsa_template_eid(reg.o_type);
  return {
    ...reg,
    o_fsa_signing_url: is_current ? reg.o_fsa_signing_url : undefined,
  } satisfies IReg;
};
