import { ExtLink } from "@better-giving/ui";
import { ExternalLinkIcon } from "lucide-react";
import {
  account_of,
  admin_ctx,
  admin_layout_mdlwr,
  site_ctx,
  user_ctx,
} from "#/.server/auth";
import { DashboardFrame, rail_from } from "#/components/dashboard-frame";
import { hosted_site_of } from "$/hosting/public";
import { db } from "$/pg/db";
import { npo_get } from "$/pg/queries/npo";
import { has_hosted_admin } from "$/pg/queries/npo-access";
import type { Route } from "./+types/route";
import { linkGroups, site_link_groups } from "./constants";
import { OrgSwitcher } from "./org-switcher";
import { admin_title } from "./page-meta";
import type { LoaderData } from "./types";

export { ErrorBoundary } from "#/components/error";

export const meta: Route.MetaFunction = ({ loaderData: d }) =>
  admin_title(d?.site_menu ? "Payouts" : "Dashboard", d?.endow.name);

export const middleware = [admin_layout_mdlwr];

export const loader = async ({ context, request }: Route.LoaderArgs) => {
  const user = context.get(user_ctx);
  const id = context.get(admin_ctx);
  const site = context.get(site_ctx);

  const npo = await npo_get(id);
  if (!npo) throw new Response("Not found", { status: 404 });

  // the layout sends an account's other urls to the landing when the site's
  // stored list governs the nonprofit (whatever state the site is in), staff
  // aside, so the menu shows the same pages and no more
  const site_menu =
    !!site || (user.role !== "admin" && (await has_hosted_admin(db, id)));

  return {
    user,
    account: await account_of(user),
    id,
    rail: rail_from(request),
    site_menu,
    site_url: site_menu ? ((await hosted_site_of(db, id))?.url ?? null) : null,
    site_session: !!site,
    endow: {
      logo: npo.logo,
      name: npo.name,
      allocation: npo.allocation,
      payout_minimum: npo.payout_minimum,
    },
  } satisfies LoaderData;
};

export default function AdminLayout({
  loaderData: data,
}: Route.ComponentProps) {
  return (
    <DashboardFrame
      rootRoute="/admin/:id/"
      linkGroups={data.site_menu ? site_link_groups : linkGroups}
      site_session={data.site_session}
      rail={data.rail}
      account={{ ...data.account, org: data.endow.name }}
      brand={<OrgSwitcher {...data.endow} />}
      phone_title={data.site_menu ? data.endow.name : undefined}
      actions={data.site_url ? <OpenSite url={data.site_url} /> : undefined}
    />
  );
}

interface IOpenSite {
  url: string;
}

/** the way out to the hosted nonprofit's own site, at the bar's end: a button
 * from 768px, and under it the glyph alone, drawn as the registry's bare icon
 * button (which is a button only, so a link takes its look) at the menu
 * glyph's size and ink across the bar */
function OpenSite({ url }: IOpenSite) {
  return (
    <>
      <ExtLink href={url} className="btn btn-secondary max-md:hidden">
        <ExternalLinkIcon aria-hidden="true" className="icon-sm" />
        Open your site
      </ExtLink>
      <ExtLink
        href={url}
        aria-label="Open your site"
        className="relative inline-grid size-5 shrink-0 place-items-center-safe rounded text-gray-12 after:absolute after:inset-[calc((100%-var(--ds-hit-target))/2)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring md:hidden"
      >
        <ExternalLinkIcon aria-hidden="true" className="size-4" />
      </ExtLink>
    </>
  );
}
