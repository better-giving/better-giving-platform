import { revoke_key } from "$/connector/keys";
import { problem } from "$/partner/problem";
import { db } from "$/pg/db";
import { type IPartnerArgs, partner_route } from "../partner/gate";
import { open_site } from "../partner/site-gate";

const NO_STORE = { "cache-control": "no-store" };

export const loader = partner_route(async () => problem("not_found"));

/** ends one of the nonprofit's connections: the assistant's next request is
 * refused. an id that is unknown, already ended or another nonprofit's answers
 * the same 404 */
export const action = partner_route(
  async ({ request, params, context }: IPartnerArgs<"id">) => {
    if (request.method !== "DELETE") return problem("not_found");
    const open = await open_site(db, request, "list_write", context);
    if (open instanceof Response) return open;
    const ended = await revoke_key(db, {
      id: params.id,
      npo_id: open.key.npo_id,
      // the person on the site may have no better.giving account
      revoked_by: null,
    });
    return ended
      ? new Response(null, { status: 204, headers: NO_STORE })
      : problem("not_found");
  }
);
