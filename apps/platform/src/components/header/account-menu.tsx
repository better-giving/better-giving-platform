import { Avatar, Menu, MenuItem, MenuSeparator } from "@better-giving/ui";
import { LayoutDashboardIcon, LogOutIcon } from "lucide-react";
import { href, useSubmit } from "react-router";

interface IAccountMenu {
  avatar: string | undefined;
}

export function AccountMenu({ avatar }: IAccountMenu) {
  const submit = useSubmit();
  return (
    <Menu
      trigger={
        <Avatar as="button" size="sm" src={avatar} aria-label="Account menu" />
      }
    >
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
          submit(null, { method: "POST", action: href("/logout") })
        }
      >
        Log out
      </MenuItem>
    </Menu>
  );
}
