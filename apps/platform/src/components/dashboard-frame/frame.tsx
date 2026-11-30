import {
  AppShell,
  MenuHeader,
  MenuItem,
  MenuSeparator,
} from "@better-giving/ui";
import { LayoutDashboardIcon, LogOutIcon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { href, Outlet, useLocation, useSubmit } from "react-router";
import { Footer } from "#/components/footer";
import { DappLogo } from "#/components/image";
import { use_session } from "#/hooks/use-session";
import { find_active_link, type LinkGroup } from "./links";

const RAIL_KEY = "dashboard:rail";

interface IDashboardFrame {
  linkGroups: LinkGroup[];
  /** the pattern each link's relative `to` hangs off, e.g. `/admin/:id/` */
  rootRoute: string;
  account: { name: string; email?: string; org?: string };
  /** the bar's title: the npo admin's org switcher */
  title?: ReactNode;
}

/** the whole dashboard page: the registry's app shell (sidebar, phone drawer,
 *  bar) around the route's outlet, and the one-line app footer under it.
 *  donor, npo admin and platform admin render this and differ only in links,
 *  account and the bar's title. the route module keeps its own middleware,
 *  loader and meta — those are route-module contracts and cannot be lifted
 *  into a component. */
export function DashboardFrame({
  linkGroups,
  rootRoute,
  account,
  title,
}: IDashboardFrame) {
  const path = useLocation().pathname;
  const submit = useSubmit();
  const { session } = use_session();
  const [collapsed, set_collapsed] = useState(false);

  // read after mount: the server cannot know the choice, and a first render
  // that disagreed with it would fail hydration
  useEffect(() => {
    try {
      set_collapsed(localStorage.getItem(RAIL_KEY) === "1");
    } catch {}
  }, []);

  // the owning link, not just a `to` prefix: a `nests` page (program-editor)
  // marks the link that declares it
  const active = find_active_link(linkGroups, rootRoute, path, {
    honour_end: true,
  });

  return (
    <div className="grid grid-cols-[minmax(0,1fr)]">
      <AppShell
        brand={<DappLogo classes="h-9 w-auto inline-block" />}
        groups={linkGroups.map((g) => ({
          title: g.title,
          items: g.links.map((l) => ({
            label: l.title,
            to: l.to,
            icon: <l.icon.fn />,
            current: active?.link === l,
          })),
        }))}
        account={{
          name: account.name,
          org: account.org,
          src: session?.avatar_url,
          menu: (
            <>
              <MenuHeader title={account.name} meta={account.email} />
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
        bar={{ title }}
        collapsed={collapsed}
        onCollapsedChange={(c) => {
          set_collapsed(c);
          try {
            localStorage.setItem(RAIL_KEY, c ? "1" : "0");
          } catch {}
        }}
      >
        {/* the page's one main landmark is the shell's: route focus lands on
            the first h1 inside it, so the views below must not render a
            <main> of their own */}
        <Outlet />
      </AppShell>
      <Footer variant="app" />
    </div>
  );
}
