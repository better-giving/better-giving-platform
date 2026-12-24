import { redirect } from "react-router";
import { safeParse } from "valibot";
import { to_auth } from "#/.server/auth";
import { fsa_template_eid } from "#/.server/registration/gen-fsa-signing-url/template";
import { reg_user } from "#/pages/registration/data/reg-user";
import { sign_exit } from "#/pages/registration/data/step-loader";
import { resp } from "@/helpers/https";
import type { IReg } from "@/reg";
import { reg_id } from "@/reg/schema";
import { reg_get } from "$/pg/queries/registration";
import type { Route } from "./+types/route";

export { action } from "#/pages/registration/data/fsa-action";

/** the page of the documents staff sent for signing, one at a time, open until
 * they are signed. their emails link here. */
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

  // a packet cast from another template isn't resumed: without its link, Sign
  // asks for a packet of the current agreement
  const is_current = reg.o_fsa_template_eid === fsa_template_eid(reg.o_type);
  return {
    ...reg,
    o_fsa_signing_url: is_current ? reg.o_fsa_signing_url : undefined,
  } satisfies IReg;
};
