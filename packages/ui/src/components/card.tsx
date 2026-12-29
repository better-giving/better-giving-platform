import { Plus } from "lucide-react";
import type {
  ComponentProps,
  KeyboardEvent,
  MouseEvent,
  MouseEventHandler,
  ReactNode,
} from "react";

/** the content card: the in-flow container on the 12px corner, a step-2 fill
 *  and a hairline edge, no shadow. header, body and footer are slots; use the
 *  ones you need. `overflow-clip` keeps a slot's fill inside the corner.
 *  each slot is 24px in from the sides, 16px under `sm` (640px). */
const card_class =
  "card-box overflow-clip rounded-card border border-hairline bg-card text-gray-12";

type Slot<T extends "div" | "section" | "footer" | "header" | "span"> = Omit<
  ComponentProps<T>,
  "className"
> & {
  /** appended last. */
  classes?: string;
};

export function Card({ classes = "", ...props }: Slot<"section">) {
  return <section className={`${card_class} ${classes}`} {...props} />;
}

/** a title and its aside. a heading inside it takes the display face. with a
 *  `CardStatus` child it is a row, the status at the end on the title's first
 *  line (`card-header` in components.css). set the title's size on the header,
 *  not the heading, so the status's line is the title's. what follows it sits
 *  16px under it. */
export function CardHeader({ classes = "", ...props }: Slot<"header">) {
  return (
    <header
      className={`card-header px-4 pbs-5 pbe-4 sm:px-6 ${classes}`}
      {...props}
    />
  );
}

/** the box for a status, badge, count or icon beside text that can wrap: one
 *  line tall at the inherited line-height, the mark centred in it, so in a row
 *  aligned to the start it sits on the text's first line. */
export function CardStatus({ classes = "", ...props }: Slot<"span">) {
  return <span className={`card-status ${classes}`} {...props} />;
}

/** a body or a footer straight after the header, and a footer straight after
 *  something flush that isn't a body and doesn't end in one. each pair's second
 *  class is the same with hidden inputs between, where the header comes first and
 *  the footer last: `of :not([type=hidden])` numbers the other elements alone. */
const after_header =
  "[:where(.card-header)+&]:pbs-0 [:where(.card-header)~&:where(:nth-child(2_of_:not([type=hidden])))]:pbs-0";
const under_flush = [
  "[:where(:not(.card-header,.card-body,[type=hidden],:has(>.card-body:nth-last-child(1_of_:not([type=hidden])))))+&]:pbs-4",
  "[:where(:not(.card-header,.card-body,[type=hidden],:has(>.card-body:nth-last-child(1_of_:not([type=hidden])))):nth-last-child(2_of_:not([type=hidden])))~&]:pbs-4",
].join(" ");

/** a footer that comes first in an element after the header or after something
 *  flush: it sits 16px under that, as it would without the element. */
const first_in_box = [
  "[:where(.card-header+*,.card-header~:nth-child(2_of_:not([type=hidden])))>&:where(:nth-child(1_of_:not([type=hidden])))]:pbs-0",
  "[:where(:not(.card-header,.card-body,[type=hidden],:has(>.card-body:nth-last-child(1_of_:not([type=hidden]))))+:not(.card-box))>&:where(:nth-child(1_of_:not([type=hidden])))]:pbs-4",
  "[:where(:not(.card-header,.card-body,[type=hidden],:has(>.card-body:nth-last-child(1_of_:not([type=hidden])))):nth-last-child(2_of_:not([type=hidden]))~:not(.card-box))>&:where(:nth-child(1_of_:not([type=hidden])))]:pbs-4",
].join(" ");

/** the content, 20px over and under it. straight after the header, or first in
 *  an element that is (a `<form>` around the body and the footer), it leaves
 *  the space over it to the header. */
export function CardBody({ classes = "", ...props }: Slot<"div">) {
  return (
    <div
      className={`card-body px-4 py-5 sm:px-6 ${after_header} [:where(.card-header+*)>&:where(:nth-child(1_of_:not([type=hidden])))]:pbs-0 ${classes}`}
      {...props}
    />
  );
}

/** the actions row: 40px under a body's last field, twice what parts two
 *  fields, 16px under a header or anything flush over it, and 20px under the
 *  card's edge with nothing over it.
 *  `card-box`, `card-header` and `card-body` are the names the parts know each
 *  other by. */
export function CardFooter({ classes = "", ...props }: Slot<"footer">) {
  return (
    <footer
      className={`flex items-center-safe gap-3 px-4 py-5 sm:px-6 ${after_header} ${under_flush} ${first_in_box} ${classes}`}
      {...props}
    />
  );
}

type CreateCommon = {
  /** the label, and the whole accessible name: the icon is hidden. */
  children: ReactNode;
  /** renders `aria-disabled="true"`: the card stays focusable, so a reason
   *  beside it can be reached, and the activation is blocked. */
  disabled?: boolean;
  /** appended last. */
  classes?: string;
};

type CreateLink = CreateCommon &
  Omit<ComponentProps<"a">, "className" | "children" | "onClick"> & {
    href: string;
    onClick?: never;
  };

type CreateButton = CreateCommon &
  Omit<
    ComponentProps<"button">,
    "className" | "children" | "type" | "disabled" | "onClick"
  > & {
    onClick: MouseEventHandler<HTMLButtonElement>;
    href?: never;
  };

const stop = (e: MouseEvent | KeyboardEvent) => {
  e.preventDefault();
  e.stopPropagation();
};

/** the card that starts creating a new one: `href` renders a link, `onClick`
 *  a button. a Plus above the label; in a grid it takes the row's height. */
export function CardCreate(props: CreateLink | CreateButton) {
  const { children, disabled = false, classes = "" } = props;
  const body = (
    <>
      <Plus aria-hidden="true" />
      {children}
    </>
  );
  const off = disabled ? { "aria-disabled": true as const } : {};
  if (props.href !== undefined) {
    const {
      children: _c,
      disabled: _d,
      classes: _cl,
      onClick: _o,
      ...rest
    } = props;
    // an anchor has no disabled state: Enter is stopped as well as the click,
    // since a handler further up can act on the key before the click fires
    return (
      <a
        {...rest}
        {...off}
        {...(disabled && {
          onClick: stop,
          onKeyDown: (e: KeyboardEvent) => {
            if (e.key === "Enter") stop(e);
          },
        })}
        className={`card-create ${classes}`}
      >
        {body}
      </a>
    );
  }
  const {
    children: _c,
    disabled: _d,
    classes: _cl,
    href: _h,
    onClick,
    ...rest
  } = props;
  return (
    <button
      {...rest}
      {...off}
      type="button"
      onClick={disabled ? stop : onClick}
      className={`card-create ${classes}`}
    >
      {body}
    </button>
  );
}
