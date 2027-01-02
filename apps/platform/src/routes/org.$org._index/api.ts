import { data, href, redirect } from "react-router";
import { can_preview } from "#/.server/can-preview";
import { get_funds_npo_memberof } from "#/.server/funds";
import { to_excerpt, to_text } from "#/components/rich-text/helpers";
import { moved } from "#/helpers/moved";
import { org_href } from "#/helpers/org-href";
import { npo_id } from "#/pages/marketplace/npo-id";
import { report_error } from "@/errors/report";
import { type IOrgShape, retired_name } from "@/org-shape";
import { hosted_site_of } from "$/hosting/public";
import { pick_layout } from "$/org-layout";
import { db } from "$/pg/db";
import {
  campaign_donor_counts,
  campaign_live_for_npo,
} from "$/pg/queries/campaign";
import { donation_message_list } from "$/pg/queries/donation-message";
import {
  npo_by_slug,
  npo_donor_count,
  npo_get,
  npo_public,
} from "$/pg/queries/npo";
import { npo_media_list } from "$/pg/queries/npo-media";
import { npo_programs } from "$/pg/queries/program";
import { reg_public_ein } from "$/pg/queries/registration";
import type { Route } from "./+types/route";
import { layout_lists, shape_counts } from "./layout-data";

/** the cdn keys on the url alone, so a response that depends on who asked
 * stays out of shared caches */
const PRIVATE = { "cache-control": "private, no-store" };

export const headers: Route.HeadersFunction = ({
  loaderHeaders,
  errorHeaders,
}) => ({
  "cache-control":
    (errorHeaders ?? loaderHeaders).get("cache-control") ??
    "public, s-maxage=60, stale-while-revalidate=300",
});

/** the profile shows up to this many featured videos */
export const MAX_VIDEOS = 4;

export const loader = async ({ params, request, url }: Route.LoaderArgs) => {
  request.signal.throwIfAborted();
  const id = npo_id(params.org);
  const npo = await (typeof id === "number" ? npo_get(id) : npo_by_slug(id));
  if (!npo || npo.active === false) throw new Response(null, { status: 404 });
  request.signal.throwIfAborted();
  // a ready hosted site owns this nonprofit's public address even while its
  // platform profile is unpublished
  let site = null;
  try {
    site = await hosted_site_of(db, npo.id);
  } catch (err) {
    if (!request.signal.aborted) report_error(err, { endow_id: npo.id });
  }
  request.signal.throwIfAborted();
  if (site) {
    throw redirect(site.url, { status: 302, headers: PRIVATE });
  }
  // the session is read only here, so a published profile stays anonymous
  if (!npo.published && !(await can_preview(request, npo.id))) {
    throw new Response(null, { status: 404, headers: PRIVATE });
  }
  // an org with a slug lives at it; its id url, and its slug in any other
  // case (npo_by_slug matches case-insensitively), are aliases. an unpublished
  // org renders in place: the 301 is publicly cached, and would name its slug
  if (
    npo.published &&
    npo.slug &&
    (typeof id === "number" || id !== npo.slug)
  ) {
    throw moved(`${org_href(npo)}${url.search}`);
  }
  request.signal.throwIfAborted();

  // a client-canceled request aborts in-flight queries on workerd; match
  // entry.server's handleError and skip reporting them as server bugs
  const report = (err: unknown) => {
    if (request.signal.aborted) return;
    report_error(err, { endow_id: npo.id });
  };

  // each read fails soft (settled below, flagged in `lists.failed`), so nothing else reports it
  const reported = <T>(deferred: Promise<T>) =>
    deferred.catch((err) => {
      report(err);
      throw err;
    });

  // a count or the ein is garnish: the profile serves without it
  const or_null = <T>(garnish: Promise<T>) =>
    garnish.catch((err) => {
      report(err);
      return null;
    });

  const funds = reported(get_funds_npo_memberof(npo.id, { published: true }));
  const media = reported(
    npo_media_list(npo.id, {
      type: "video",
      featured: true,
      limit: MAX_VIDEOS,
    }).then((x) => x.items)
  );
  const programs = reported(npo_programs(npo.id));
  const donors_read = or_null(npo_donor_count(npo.id));
  // only a published profile describes itself to crawlers
  const reg_read = npo.published ? or_null(reg_public_ein(npo.id)) : null;
  const messages_read = donation_message_list(String(npo.id), {
    limit: 10,
    with_message: true,
  })
    .then((page) => ({
      messages: page.items
        .filter((m) => m.donor_message?.trim())
        .map((m) => ({
          id: m.id,
          name: m.donor_name || "Donor",
          message: m.donor_message as string,
        })),
      // a cursor into the messages-only feed: resume it with /api/npo/:id/donors?with_message=1&next=
      messages_next: page.next ?? null,
    }))
    .catch((err) => {
      report(err);
      return { messages: [], messages_next: null };
    });

  const campaigns_read = campaign_live_for_npo(npo.id).then(async (rows) => {
    request.signal.throwIfAborted();
    const supporters = await or_null(
      campaign_donor_counts(rows.map((c) => c.id))
    );
    return rows.map((c) => {
      // a campaign page lives under its owner's slug, else its owner's id
      const to = href("/org/:org/:campaign", {
        org: c.owner_slug ?? String(c.owner_npo_id),
        campaign: c.slug,
      });
      const official = c.owner_npo_id === npo.id && !c.is_supporter;
      return {
        id: c.id,
        name: c.name,
        to,
        image: c.hero ?? null,
        // its own, without the org's in its place
        banner: c.banner ?? null,
        raised: c.raised,
        target: c.target,
        official,
        // the owner's name, on a campaign this org joined but doesn't run
        with_org: c.owner_npo_id === npo.id ? null : c.owner_name,
        is_supporter: c.is_supporter,
        // the supporter's name, on an approved supporter campaign
        supporter_name: c.is_supporter ? c.creator_name.trim() || null : null,
        ends_at: c.ends_at,
        mark: c.mark,
        excerpt: to_excerpt(c.description_pt),
        supporters: supporters?.get(c.id) ?? null,
        // the campaign page carries the donation form
        donate_to: to,
      };
    });
  });

  // the layout needs the lists' counts; a rejected read flags its section as failed
  const settled_lists = Promise.allSettled([funds, media, programs]);

  let campaigns: Awaited<typeof campaigns_read>;
  let donors: Awaited<typeof donors_read>;
  let registration: Awaited<typeof reg_read>;
  let messages: { id: string; name: string; message: string }[];
  let messages_next: string | null;
  let funds_read: Awaited<typeof settled_lists>[0];
  let media_read: Awaited<typeof settled_lists>[1];
  let programs_read: Awaited<typeof settled_lists>[2];
  try {
    [
      campaigns,
      donors,
      registration,
      { messages, messages_next },
      [funds_read, media_read, programs_read],
    ] = await Promise.all([
      campaigns_read,
      donors_read,
      reg_read,
      messages_read,
      settled_lists,
    ]);
  } catch (err) {
    // on a non-aborted failure (e.g. campaign_live_for_npo), drain sibling reads
    // before with_db_scope ends the pool so queued queries are not stranded
    if (!request.signal.aborted) {
      await Promise.allSettled([
        donors_read,
        reg_read,
        messages_read,
        settled_lists,
      ]);
    }
    throw err;
  }

  // do not pick a layout or return a degraded 200 for a client-canceled request
  request.signal.throwIfAborted();

  const now = new Date();
  const lists = layout_lists({
    npo,
    campaigns,
    funds: funds_read,
    programs: programs_read,
    media: media_read,
    now,
  });
  const shape: IOrgShape = {
    story_chars: to_text(npo.overview_pt).trim().length,
    tagline_chars: npo.tagline?.trim().length ?? 0,
    name_chars: npo.name.trim().length,
    has_banner: !!npo.image,
    has_logo: !!npo.logo,
    ...shape_counts(lists),
  };
  const { layout, by } = await pick_layout(shape);
  request.signal.throwIfAborted();

  return data(
    {
      npo: npo_public(npo),
      /** absent: ready hosted nonprofits redirect above */
      donate_url: undefined,
      url: new URL(org_href(npo), url).toString(),
      donors,
      /** an approved 501(c)(3) registration's ein */
      ein: registration?.ein ?? null,
      messages,
      messages_next,
      campaigns,
      // the old name, for a tab still on the build before the four layouts
      layout: retired_name(layout, shape.story_chars),
      page_layout: layout,
      layout_by: by,
      shape,
      lists,
      // epoch ms, so the server render and hydration count from one instant
      now: now.getTime(),

      // settled by now; still sent as promises for a client built before `lists`, whose page awaits them
      funds,
      media,
      programs,
    },
    npo.published ? undefined : { headers: PRIVATE }
  );
};
