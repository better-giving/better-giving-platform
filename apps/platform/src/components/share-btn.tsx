import { Image, popup_anim, popup_text } from "@better-giving/ui";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@ui-sdk/react/menu";
import { LinkIcon, MailIcon, ShareIcon } from "lucide-react";
import type React from "react";
import facebook from "#/assets/icons/social/facebook.webp";
import instagram from "#/assets/icons/social/instagram.webp";
import linkedin from "#/assets/icons/social/linkedin.webp";
import x from "#/assets/icons/social/x.webp";

interface IShareButton {
  orgName: string;
  url: string;
  classes?: string;
}

interface IMenuItem {
  name: string;
  icon: React.JSX.Element;
  getShareLink: (props: IShareButton) => string;
}

export function ShareButton({ classes = "", ...p }: IShareButton) {
  const menuItems: IMenuItem[] = [
    {
      name: "Facebook",
      icon: <Image src={facebook} width={18} alt="letter F" />,
      getShareLink: ($) => {
        return `https://www.facebook.com/dialog/share?app_id=1286913222079194&display=popup&href=${encodeURIComponent($.url)}`;
      },
    },
    {
      name: "Twitter",
      icon: <Image src={x} width={14} alt="letter X" />,
      getShareLink: ($) => {
        const text = `Please support ${$.orgName} ${$.url} via @betterdotgiving`;
        return `https://x.com/intent/tweet?text=${encodeURIComponent(text)}`;
      },
    },
    {
      name: "LinkedIn",
      icon: <Image src={linkedin} width={20} alt="letters i & n" />,
      getShareLink: ($) => {
        const text = `Please support ${$.orgName} ${$.url} via @better giving`;
        return `https://www.linkedin.com/feed/?shareActive=true&text=${encodeURIComponent(text)}`;
      },
    },
    {
      name: "Instagram",
      icon: <Image src={instagram} width={14} alt="rounded corner camera" />,
      getShareLink: ($) =>
        `https://www.instagram.com/?url=${encodeURIComponent($.url)}`,
    },
    {
      name: "Email",
      icon: <MailIcon className="icon-md" />,
      getShareLink: ($) =>
        `mailto:?subject=${encodeURIComponent(`Support ${$.orgName}`)}`,
    },
  ];

  return (
    <div className={classes}>
      {/* the ends stop, and a press outside reaches what it lands on */}
      <Menu loop={false} modal={false}>
        <MenuTrigger
          aria-label="Share"
          className="glyph-btn focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2 text-primary hover:text-primary transition-colors duration-base"
        >
          <ShareIcon className="icon-xl" />
        </MenuTrigger>
        <MenuContent
          align="center"
          sideOffset={8}
          className={`grid grid-cols-2 w-max p-3 rounded-card bg-popover text-gray-12 shadow-floating outline-none ${popup_text} ${popup_anim}`}
        >
          {menuItems.map((item) => (
            <MenuItem
              key={item.name}
              value={item.name}
              render={
                // biome-ignore lint/a11y/useAnchorContent: the row's label is its content
                <a
                  href={item.getShareLink({
                    orgName: p.orgName,
                    url: p.url,
                  })}
                  target="_blank"
                  rel="noopener noreferrer"
                />
              }
              className="data-highlighted:bg-gray-4 data-highlighted:text-gray-12 data-highlighted:outline-2 data-highlighted:outline-ring data-highlighted:-outline-offset-2 flex items-center gap-3 px-3 py-2 rounded text-gray-11 hover:text-gray-12"
            >
              {item.icon}
              <span className="text-sm ">{item.name}</span>
            </MenuItem>
          ))}
          <MenuItem
            value="copy-link"
            onSelect={() => {
              navigator.clipboard.writeText(p.url);
            }}
            className="data-highlighted:bg-gray-4 data-highlighted:text-gray-12 data-highlighted:outline-2 data-highlighted:outline-ring data-highlighted:-outline-offset-2 cursor-pointer border-t border-hairline text-sm col-span-full flex items-center gap-3 w-full px-3 py-2 rounded hover:text-gray-12"
          >
            <LinkIcon className="icon-md" />
            Copy link
          </MenuItem>
        </MenuContent>
      </Menu>
    </div>
  );
}
