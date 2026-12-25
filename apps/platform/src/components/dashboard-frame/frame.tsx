import {
  AppShell,
  MenuHeader,
  MenuItem,
  MenuSeparator,
  RouteProgress,
} from "@better-giving/ui";
import { LayoutDashboardIcon, LogOutIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { href, Outlet, useLocation, useParams, useSubmit } from "react-router";
import { Footer } from "#/components/footer";
import { DappLogo } from "#/components/image";
import { use_owns_route_progress } from "#/components/nav-progress";
import { use_route_progress } from "#/hooks/use-route-progress";
import { use_session } from "#/hooks/use-session";
import { find_active_link, type LinkGroup } from "./links";
import { save_rail } from "./rail";

interface IDashboardFrame {
  linkGroups: LinkGroup[];
  /** what waits behind a link, by that link's `to`, and where it waits */
  counts?: Record<string, { count: number; to: string }>;
  /** the pattern each link's relative `to` hangs off, e.g. `/admin/:id/` */
  rootRoute: string;
  account: { name: string; email?: string; org?: string };
  /** the rail's saved choice, from the layout loader (`rail_from`) */
  rail: boolean;
  /** the sidebar head's mark, in the drawer's head too: the npo admin's org
   *  switcher takes the app mark's place. default is the app mark */
  brand?: ReactNode;
  /** the bar's title */
  title?: ReactNode;
  /** the bar's title under 768px in place of the section's name */
  phone_title?: string;
  /** what sits at the bar's end, at every width: from 768px a page with no
   *  title draws its bar for it */
  actions?: ReactNode;
}

/** the whole dashboard page: the registry's app shell (sidebar, phone drawer,
 *  bar) around the route's outlet, and the one-line app footer under it.
 *  donor, npo admin and platform admin render this and differ only in links,
 *  account, the sidebar head's brand and the bar's title. the route module
 *  keeps its own middleware, loader and meta — those are route-module
 *  contracts and cannot be lifted into a component. */
export function DashboardFrame({
  linkGroups,
  counts,
  rootRoute,
  account,
  rail,
  brand,
  title,
  phone_title,
  actions,
}: IDashboardFrame) {
  const path = useLocation().pathname;
  const submit = useSubmit();
  const { session } = use_session();
  const [collapsed, set_collapsed] = useState(rail);
  // a different org is a different page tree: remounting the shell on a switch
  // starts it fresh for that org, a phone drawer included
  const org_id = useParams().id;
  // the shell's line is the page's one: the root line stands down for a run
  // that starts while this frame is mounted
  use_owns_route_progress();
  const { name, email } = account;

  // the owning link, not just a `to` prefix: a `nests` page (program-editor)
  // marks the link that declares it
  const active = find_active_link(linkGroups, rootRoute, path, {
    honour_end: true,
  });
  // the section a page belongs to, nested or not: an `end` link (Campaigns) is
  // the page only at its own address, and holds the pages under it. the bar
  // names it and the sidebar marks it
  const section = find_active_link(linkGroups, rootRoute, path);

  return (
    <div className="grid grid-cols-[minmax(0,1fr)]">
      <AppShell
        key={org_id}
        brand={brand ?? <DappLogo classes="h-9 w-auto inline-block" />}
        groups={linkGroups.map((g) => ({
          title: g.title,
          items: g.links.map((l) => ({
            label: l.title,
            to: counts?.[l.to]?.to ?? l.to,
            count: counts?.[l.to]?.count,
            icon: <l.icon.fn style={{ inlineSize: "1em", blockSize: "1em" }} />,
            current: active?.link === l || (section?.link === l && "ancestor"),
          })),
        }))}
        account={{
          name,
          org: account.org,
          src: session?.avatar_url,
          menu: (
            <>
              <MenuHeader title={name} meta={email} />
              <MenuSeparator />
              <MenuItem
                value="dashboard"
                icon={<LayoutDashboardIcon />}
                to={href("/dashboard")}
              >
                Dashboard
              </MenuItem>
              <MenuItem
                value="logout"
                icon={<LogOutIcon />}
                onSelect={() =>
                  submit(null, { method: "POST", action: href("/logout") })
                }
              >
                Log out
              </MenuItem>
            </>
          ),
        }}
        bar={{
          title: title ?? undefined,
          // the phone's only sign of where you are: the sidebar is a drawer
          // there. from md the marked row says it, so a page with no title and
          // no actions draws no bar at all, and a page under an `end` link
          // (campaigns/new) names itself with its own breadcrumb
          phone_title:
            title == null ? (phone_title ?? section?.link.title) : undefined,
          actions,
        }}
        collapsed={collapsed}
        onCollapsedChange={(c) => {
          set_collapsed(c);
          save_rail(c);
        }}
      >
        {/* the shell pins the line across the page column, a direct child of
            its children and none in `bar`; the bar is gone from md */}
        <FrameProgress />
        {/* the page's one main landmark is the shell's: route focus lands on
            the first h1 inside it, so the views below must not render a
            <main> of their own. the wrapper is the container the views'
            `@sm:`/`@lg:` queries measure (the shell's <main> is none), and its
            negative margins give back the shell's own page padding: every view
            still spells its own gutter (`px-4 md:px-10`), so keeping both
            would double it. a view that drops its gutter retires the margins.
            the last class is for the shared fields (`ImgEditor`, `FileDropzone`)
            that offset an anchored landing by 24 for a sticky header: public
            pages keep it, and here only the phone has a bar to clear. */}
        <div className="@container min-w-0 -mx-5 -my-6 md:-mx-10 md:-my-8 md:[&_.scroll-mt-24]:scroll-mt-0">
          <Outlet />
        </div>
      </AppShell>
      <Footer variant="app" />
    </div>
  );
}

/** the shell's route-load line, on its own so a tick re-renders the line and
 *  not the shell around it. it renders `RouteProgress` with no wrapper: the
 *  shell pins it as a direct DOM child of its page column */
function FrameProgress() {
  const value = use_route_progress();
  return value == null ? null : <RouteProgress value={value} />;
}
