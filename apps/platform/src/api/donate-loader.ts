import { data, type LoaderFunctionArgs, redirect } from "react-router";
import * as v from "valibot";
import { type AuthUser, get_session } from "#/.server/auth";
import { npo_id } from "#/pages/marketplace/npo-id";
import { report_error } from "@/errors/report";
import { resp, search } from "@/helpers/https";
import type { IProgram } from "@/npo";
import { program_id } from "@/npo/schema";
import { hosted_site_of, site_form_of } from "$/hosting/public";
import { db } from "$/pg/db";
import {
  type INpoPublic,
  npo_by_slug,
  npo_get,
  npo_public,
} from "$/pg/queries/npo";
import { npo_program_get, npo_program_owned } from "$/pg/queries/program";

export interface DonateData {
  id: number;
  endow: INpoPublic;
  /** need to await */
  program?: IProgram;
  user?: AuthUser;
  base_url: string;
  /** the `:id` segment the visitor used — numeric id or org slug */
  arrived: string;
  /** the address of the hosted site's main form, for the widget to show */
  site_form?: string;
}

const donate_data = async (
  { params, request, url }: LoaderFunctionArgs,
  to_site: boolean
) => {
  const { programId } = search(url);
  const p1 = v.safeParse(v.optional(program_id), programId);
  if (p1.issues) throw resp.status(400, p1.issues[0].message);
  const pid = p1.output;
  // same split as the marketplace profile: a number-like segment is an id
  const key = npo_id(params.id ?? "");
  const endow = await (typeof key === "number"
    ? npo_get(key)
    : npo_by_slug(key));
  if (!endow || endow.active === false) {
    throw new Response(null, { status: 404 });
  }
  const id = endow.id;
  // another npo's program is dropped, not refused: the link still reaches this npo
  const program =
    pid && (await npo_program_owned(id, pid))
      ? await npo_program_get(pid)
      : undefined;

  // a program gift on the donate page stays on Platform: the redirect goes to
  // the site's home page and would drop the program
  if (to_site && !program) {
    // a failed lookup serves the page, as the org loader does
    let site = null;
    try {
      site = await hosted_site_of(db, id);
    } catch (err) {
      report_error(err, { endow_id: id });
    }
    // never cached: a site that is paused or failed must stop getting donors at once
    if (site) {
      throw redirect(site.url, {
        status: 302,
        headers: { "cache-control": "private, no-store" },
      });
    }
  }

  const { user } = await get_session(request);

  return data({
    id,
    endow: npo_public(endow),
    program,
    user,
    base_url: url.origin,
    arrived: params.id ?? String(id),
    site_form: to_site
      ? undefined
      : ((await site_form_of(db, id, null)) ?? undefined),
  } satisfies DonateData);
};

/** the widget's: it sits in a frame on the nonprofit's website, so it is never
 * redirected, and shows the site's main form when `site_form_of` gives one */
export const loader = (args: LoaderFunctionArgs) => donate_data(args, false);

/** `loader`, but a nonprofit with a hosted, ready site sends the donor there */
export const site_loader = (args: LoaderFunctionArgs) =>
  donate_data(args, true);
