import { Accordion as Ark } from "@ark-ui/react/accordion";
import type { ReactNode } from "react";
import { DrawerIcon } from "./icon/drawer-icon";

export interface IAccordionItem {
  value: string;
  /** the question, or whatever names the panel */
  trigger: ReactNode;
  content: ReactNode;
}

interface Props {
  items: IAccordionItem[];
  /** `compact` is a tight list inside a card; `divided` is a padded, ruled
   * list for a page section; `box` is one row that is a card's whole content —
   * no outer margins, and the trigger's type is the caller's */
  variant?: "compact" | "divided" | "box";
  /** wraps each trigger in a heading of this level, so the rows sit in the
   * page outline; leave it off when a heading above the list already names it */
  heading_level?: 2 | 3 | 4 | 5 | 6;
  /** the `value` of the row open on first render, in Ark's one-item array;
   * none by default. One row opens at a time, so name one.
   * Read once, so a caller that changes it later remounts the list. */
  default_value?: string[];
  /** outer placement only — width, margin */
  className?: string;
}

const looks = {
  compact: {
    root: "",
    trigger: "flex items-start justify-between gap-2 mb-2 w-full",
    label: "text-left text-sm group-data-[state=open]:font-semibold",
    icon: "icon-sm mt-0.5",
    content: "text-sm grid gap-3 text-gray-11 mb-6",
  },
  divided: {
    root: "divide-y divide-hairline",
    trigger: "flex items-center justify-between gap-2 w-full py-6 px-4",
    label: "text-left group-data-[state=open]:font-semibold",
    icon: "icon-md",
    content: "pb-4 px-4",
  },
  box: {
    root: "",
    trigger: "flex items-start justify-between gap-2 w-full",
    label: "text-left",
    icon: "icon-lg",
    content: "pt-4",
  },
};

export function Accordion({
  items,
  variant = "compact",
  heading_level,
  default_value,
  className = "",
}: Props) {
  const look = looks[variant];
  const Heading = heading_level ? (`h${heading_level}` as const) : null;
  return (
    <Ark.Root
      collapsible
      defaultValue={default_value}
      className={`${look.root} ${className}`}
    >
      {items.map((it) => (
        <Ark.Item key={it.value} value={it.value} className="group">
          {Heading ? (
            // base.css sets headings in the display face at bold, and the
            // button inherits it; the trigger keeps the body face either way
            <Heading className="font-body font-normal">
              <Trigger look={look}>{it.trigger}</Trigger>
            </Heading>
          ) : (
            <Trigger look={look}>{it.trigger}</Trigger>
          )}
          <Ark.ItemContent className="overflow-hidden data-[state=open]:animate-accordion-down data-[state=closed]:animate-accordion-up">
            <div className={look.content}>{it.content}</div>
          </Ark.ItemContent>
        </Ark.Item>
      ))}
    </Ark.Root>
  );
}

interface ITrigger {
  look: (typeof looks)[keyof typeof looks];
  children: ReactNode;
}

function Trigger({ look, children }: ITrigger) {
  return (
    <Ark.ItemTrigger className={look.trigger}>
      <span className={look.label}>{children}</span>
      <DrawerIcon
        is_open={false}
        className={`${look.icon} group-data-[state=open]:rotate-180`}
      />
    </Ark.ItemTrigger>
  );
}
