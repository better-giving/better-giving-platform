import { Button, MenuItem, MenuSeparator, TopBar } from "@better-giving/ui";
import { LayoutDashboardIcon, LogOutIcon } from "lucide-react";
import { href, useLocation, useSubmit } from "react-router";
import { DappLogo } from "#/components/image";
import { auth_routes } from "#/constants/routes";
import { login_url } from "#/helpers/login-url";
import { use_session } from "#/hooks/use-session";

interface IAppHeader {
  /** minimal: browse pages, logo + the visitor's auth control. bare: the auth
   *  funnel, logo only */
  variant?: "minimal" | "bare";
  classes?: string;
}

/** the public pages' bar: the registry's top bar, the logo in its brand slot
 *  and, signed in, the account menu in its account slot */
export function AppHeader({ variant = "minimal", classes }: IAppHeader) {
  const { session, is_loading } = use_session();
  const { pathname: p, search: s } = useLocation();
  const submit = useSubmit();
  const to = auth_routes.includes(p) ? undefined : p + s;
  const brand = <DappLogo classes="h-9 w-auto inline-block" />;

  if (variant === "bare") return <TopBar brand={brand} classes={classes} />;

  return (
    <TopBar
      brand={brand}
      classes={classes}
      // pending holds the avatar's room while the session resolves, so the bar
      // does not reflow when it lands
      account={
        is_loading
          ? "pending"
          : session?.signed_in
            ? {
                name: session.name ?? "Account",
                label: "Account menu",
                src: session.avatar_url,
                menu: (
                  <>
                    <MenuItem
                      value="dashboard"
                      icon={<LayoutDashboardIcon />}
                      to={href("/dashboard")}
                    >
                      Dashboard
                    </MenuItem>
                    <MenuSeparator />
                    <MenuItem
                      value="logout"
                      icon={<LogOutIcon />}
                      onSelect={() =>
                        submit(null, {
                          method: "POST",
                          action: href("/logout"),
                        })
                      }
                    >
                      Log out
                    </MenuItem>
                  </>
                ),
              }
            : undefined
      }
      signed_out={
        to && (
          <Button variant="secondary" to={login_url(to)}>
            Log in
          </Button>
        )
      }
    />
  );
}
