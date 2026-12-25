import { data, replace } from "react-router";
import { user_ctx } from "#/.server/auth";
import { replaceWithSuccess } from "#/.server/toast";
import {
  campaign_href,
  read_submission,
  send_page,
  send_refusal,
} from "#/routes/_app.campaigns.new/api";
import {
  change_npo_href,
  edit_href,
  type IRefusal,
} from "#/routes/_app.campaigns.new/schema";
import { resp, search } from "@/helpers/https";
import { db } from "$/pg/db";
import { user_reaches_npo } from "$/pg/queries/npo-access";
import {
  sc_get_for_supporter,
  sc_npo,
  sc_save,
} from "$/pg/queries/supporter-campaign";
import type { Route } from "./+types/route";

/** the person's campaign while its page can be edited, and the nonprofit in
 * `?npo=` a draft is moving to: undefined when there is none by that number, or
 * the person administers it */
async function editable({ context, params, url }: Route.LoaderArgs) {
  const user = context.get(user_ctx);
  const row = await sc_get_for_supporter(user.id, params.id);
  if (!row) throw resp.status(404);
  const live = row.status === "live";
  if (!live && row.status !== "draft" && row.status !== "declined") {
    return replace(campaign_href(row.id));
  }
  const npo_id = Number(search(url).npo);
  const moving = !live && npo_id > 0 && npo_id !== row.npo.id;
  const picked =
    moving && !(await user_reaches_npo(db, user.id, npo_id))
      ? await sc_npo(npo_id)
      : undefined;
  return { user, row, live, moving, picked };
}

export const loader = async (args: Route.LoaderArgs) => {
  const at = await editable(args);
  if (at instanceof Response) return at;
  const { row, live, picked } = at;
  const npo = picked ?? (await sc_npo(row.npo.id));
  if (!npo) throw resp.status(404);
  return {
    id: row.id,
    page: row.page,
    live,
    npo,
    /** the form's nonprofit is not the stored one yet, and a save makes it so */
    moved: !!picked?.open,
    origin: args.url.origin,
  };
};

export const action = async (args: Route.ActionArgs) => {
  const at = await editable(args);
  if (at instanceof Response) return at;
  const { user, row, live, moving, picked } = at;

  const read = await read_submission(args.request);
  if ("errors" in read) {
    return data<IRefusal>({ errors: read.errors }, { status: 400 });
  }
  const { intent, page } = read;
  // a live page changes only by a request the nonprofit approves
  if (live && intent !== "send") throw resp.status(400);

  // the stored nonprofit is not the one on the form, so it is sent nothing
  const no_move = moving && !picked?.open;
  const refusal =
    intent === "send" && !no_move
      ? await send_refusal(user.id, page)
      : undefined;
  if (!live) {
    const npo_id = picked?.open ? picked.id : undefined;
    const saved = await sc_save(user.id, row.id, page, npo_id);
    if (saved === "refused") return replace(campaign_href(row.id));
  }
  if (intent === "move") return replace(change_npo_href(row.id));
  if (intent === "save") {
    return replaceWithSuccess(edit_href(row.id), "Draft saved");
  }
  if (no_move) {
    if (!picked) return replace(edit_href(row.id));
    return data<IRefusal>({ errors: {}, closed: true });
  }
  const sent = refusal ?? (await send_page(user.id, row.id, page));
  return sent instanceof Response ? sent : data<IRefusal>(sent);
};
