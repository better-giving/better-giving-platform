import { data, replace } from "react-router";
import { user_ctx } from "#/.server/auth";
import { replaceWithSuccess } from "#/.server/toast";
import {
  edit_href,
  type IRefusal,
} from "#/components/supporter-campaign/schema";
import {
  campaign_href,
  read_submission,
  send_page,
  send_refusal,
} from "#/components/supporter-campaign/submit.server";
import { resp } from "@/helpers/https";
import {
  sc_get_for_supporter,
  sc_npo,
  sc_save,
} from "$/pg/queries/supporter-campaign";
import type { Route } from "./+types/route";

/** the person's campaign while its page can be edited */
async function editable({ context, params }: Route.LoaderArgs) {
  const user = context.get(user_ctx);
  const row = await sc_get_for_supporter(user.id, params.id);
  if (!row) throw resp.status(404);
  const live = row.status === "live";
  if (!live && row.status !== "draft" && row.status !== "declined") {
    return replace(campaign_href(row.id));
  }
  return { user, row, live };
}

export const loader = async (args: Route.LoaderArgs) => {
  const at = await editable(args);
  if (at instanceof Response) return at;
  const { row, live } = at;
  const npo = await sc_npo(row.npo.id);
  if (!npo) throw resp.status(404);
  return {
    id: row.id,
    page: row.page,
    live,
    npo,
    origin: args.url.origin,
  };
};

export const action = async (args: Route.ActionArgs) => {
  const at = await editable(args);
  if (at instanceof Response) return at;
  const { user, row, live } = at;

  const read = await read_submission(args.request);
  if ("errors" in read) {
    return data<IRefusal>({ errors: read.errors }, { status: 400 });
  }
  const { intent, page } = read;
  // a live page changes only by a request the nonprofit approves
  if (live && intent !== "send") throw resp.status(400);

  const refusal =
    intent === "send" ? await send_refusal(user.id, page) : undefined;
  if (!live) {
    const saved = await sc_save(user.id, row.id, page);
    if (saved === "refused") return replace(campaign_href(row.id));
  }
  if (intent === "save") {
    return replaceWithSuccess(edit_href(row.id), "Draft saved");
  }
  const sent = refusal ?? (await send_page(user.id, row.id, page));
  return sent instanceof Response ? sent : data<IRefusal>(sent);
};
