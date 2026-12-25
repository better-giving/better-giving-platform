import {
  HoverCardArrow,
  HoverCardContent,
  HoverCardTrigger,
  HoverCard as UiHoverCard,
} from "@ui-sdk/react/hover-card";
import type { ComponentProps, ReactNode } from "react";
import { popup_anim, popup_shell, popup_text } from "./popup";

// no-op: `Content` draws the arrow itself (see tooltip.tsx for the same
// pattern). callers may render `<Arrow />`; it renders nothing.
export function Arrow() {
  return null;
}

/** the card itself. the arrow sits outside its edge, so it must not clip: put
 * `overflow-*` on an element inside it */
export function Content({
  className = "",
  children,
  ...props
}: ComponentProps<"div">) {
  return (
    <HoverCardContent
      className={`${popup_anim} ${popup_shell} ${popup_text} ${className}`}
      // 4px from the trigger to the arrow's box, and the 5px of that box that
      // sits outside the card
      sideOffset={9}
      collisionPadding={16}
      {...props}
    >
      {/* turned so its top and left sides face out */}
      <HoverCardArrow
        dir="ltr"
        className="absolute -inset-bs-1.5 size-2.5 rotate-45 border-bs border-s border-hairline bg-popover data-[side=top]:inset-bs-auto data-[side=top]:-inset-be-1.5 data-[side=top]:rotate-225"
      />
      {children}
    </HoverCardContent>
  );
}

interface Props {
  /** must be wrapped by Content */
  tip: ReactNode;
  children: React.JSX.Element;
}
export function HoverCard(props: Props) {
  return (
    <UiHoverCard delay={100} closeDelay={200}>
      <HoverCardTrigger render={props.children} />
      {props.tip}
    </UiHoverCard>
  );
}
