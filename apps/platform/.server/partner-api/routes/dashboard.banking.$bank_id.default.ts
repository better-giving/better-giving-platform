import * as v from "valibot";
import { $int_gte1 } from "@/schemas";
import { set_default_core } from "../../banking/set-default";
import { no_store } from "../../partner/dashboard/page";
import { method_row } from "../../partner/dashboard/rows";
import { type IPartnerArgs, partner_route } from "../../partner/gate";
import { open_member } from "../../partner/member-gate";
import { problem } from "../../partner/problem";
import { db } from "../../pg/db";
import { bapp_get } from "../../pg/queries/banking";

export const loader = partner_route(async () => problem("not_found"));

/** makes a bank account the default payout method, by the page's rules. one
 * that already is answers the same, so a retry needs no key */
export const action = partner_route(
  async ({ request, context, params }: IPartnerArgs<"bank_id">) => {
    if (request.method !== "POST") return problem("not_found");
    const m = await open_member(db, request, "list_write", context);
    if (m instanceof Response) return m;

    const p = v.safeParse($int_gte1, params.bank_id);
    if (p.issues) return problem("not_found");

    const done = await set_default_core(m.npo_id, p.output);
    if ("not_found" in done) return problem("not_found");
    if ("refusal" in done) {
      return problem("unprocessable", { detail: done.refusal });
    }
    // read back, so the answer shows the status the write left
    const bapp = await bapp_get(String(p.output));
    if (!bapp || bapp.npo_id !== m.npo_id) return problem("not_found");
    return no_store({ method: method_row(bapp) });
  }
);
