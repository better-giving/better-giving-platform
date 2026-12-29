import { Check, LoaderCircle } from "lucide-react";
import type { ComponentProps, MouseEvent, ReactElement } from "react";
import { Link } from "react-router";
import { Content, Tooltip } from "./tooltip";

type Size = "md" | "sm" | "xs-plus" | "xs";

/** full literal class strings, never composed: tailwind v4 is a jit over
 *  source text. the hover and press guards keep an off, busy, done, held-open
 *  toggled or active button on its own ink. */
const base = [
  "relative inline-grid shrink-0 cursor-pointer place-items-center-safe rounded text-gray-11 transition-colors duration-fast",
  "[&>svg]:size-full",
  "after:absolute after:inset-[calc((100%-var(--ds-hit-target))/2)]",
  "hover:not-disabled:not-aria-disabled:not-aria-busy:not-data-[done=true]:not-aria-expanded:not-aria-pressed:not-data-[active=true]:text-gray-12",
  "active:not-disabled:not-aria-disabled:not-aria-busy:not-data-[done=true]:not-aria-expanded:not-aria-pressed:not-data-[active=true]:text-gray-12",
  "active:not-disabled:not-aria-disabled:not-aria-busy:not-data-[done=true]:translate-y-px",
  // forced colors drop the ink: a Highlight ring marks it held
  "aria-expanded:text-accent-11 forced-colors:aria-expanded:outline-2 forced-colors:aria-expanded:outline-offset-2 forced-colors:aria-expanded:outline-[Highlight]",
  "aria-pressed:text-accent-11 aria-pressed:[&>svg]:fill-current",
  "data-[active=true]:text-accent-11 data-[active=true]:[&>svg]:fill-current",
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
  "disabled:cursor-not-allowed disabled:opacity-60 aria-disabled:cursor-not-allowed aria-disabled:opacity-60",
  "aria-busy:pointer-events-none",
  "data-[done=true]:pointer-events-none data-[done=true]:text-success-subtle-fg",
].join(" ");
const size_class: Record<Size, string> = {
  md: "size-5",
  sm: "size-4",
  "xs-plus": "size-3.5",
  xs: "size-3",
};

interface IShared {
  /** the name, and the tooltip's text. */
  "aria-label": string;
  /** the glyph, a lucide icon element or a `SplitDonut`; it is drawn at the
   *  button's size. */
  icon: ReactElement;
  /** `md` is a 20px glyph, `sm` 16px, `xs-plus` 14px (beside 14px text) and
   *  `xs` 12px; the hit area is the same for all four. @default "md" */
  size?: Size;
  /** a setting is off its default (a filter applied): accent-11 ink and a
   *  filled glyph, kept on hover and press. a look, not a toggle state, so it
   *  writes `data-active`, never `aria-pressed`. */
  is_active?: boolean;
  /** `false` draws no tooltip, for a button that takes focus as its
   *  surface opens (a drawer's close), where a tip would hang over the
   *  surface's head. @default true */
  tip?: boolean;
  /** where the tooltip opens: under the button (`block-end`), or 8px past
   *  the inline end of the `<aside>` it sits in, level with it, as an
   *  icon-only rail's tips (`inline-end`). @default "block-end" */
  tip_side?: "block-end" | "inline-end";
  /** appended last. */
  classes?: string;
}

type Own = "className" | "children" | "aria-label";

type ButtonForm = IShared & {
  to?: never;
  href?: never;
  /** in flight: the glyph turns into a spinning loader-circle and the button
   *  takes no pointer; focus stays (`aria-busy`, `aria-disabled`). */
  is_loading?: boolean;
  /** the work succeeded: a check in the success ink. hold it 2000ms. */
  is_done?: boolean;
} & Omit<ComponentProps<"button">, Own>;

/** a link is never off, in flight or done: nothing would stop it navigating. */
type NoButtonState = {
  is_loading?: never;
  is_done?: never;
  disabled?: never;
  "aria-disabled"?: never;
  type?: never;
};

type LinkForm = IShared &
  NoButtonState & { href?: never } & Omit<
    ComponentProps<typeof Link>,
    Own | keyof NoButtonState
  >;

type AnchorForm = IShared &
  NoButtonState & { href: string; to?: never } & Omit<
    ComponentProps<"a">,
    Own | "href" | keyof NoButtonState
  >;

type Props = ButtonForm | LinkForm | AnchorForm;

/** the glyph alone, no container or padding: a row's "more", close, copy,
 *  clear. named by `aria-label`, which the registry tooltip shows on hover and
 *  focus unless `tip` is false. pass `aria-expanded` when it opens a menu, `aria-pressed` when it
 *  toggles, `to` or `href` when it opens a page. */
export function BareIconButton({
  icon,
  size = "md",
  is_active = false,
  tip = true,
  tip_side,
  classes = "",
  ...rest
}: Props) {
  const look = {
    ...(is_active && { "data-active": "true" }),
    className: `${base} ${size_class[size]} ${classes}`,
  };
  let control: ReactElement;
  // a press that acts leaves no tip behind; a link always acts
  let acts = true;
  if (rest.to !== undefined) {
    control = (
      <Link {...rest} {...look}>
        {icon}
      </Link>
    );
  } else if (rest.href !== undefined) {
    control = (
      <a {...rest} {...look}>
        {icon}
      </a>
    );
  } else {
    const { is_loading, is_done, type = "button", onClick, ...attrs } = rest;
    // aria-disabled keeps focus and the pointer, so the tooltip can still say
    // what it is; the click is stopped, as it is in flight and while done
    const off =
      attrs["aria-disabled"] === true || attrs["aria-disabled"] === "true";
    const blocked = off || !!is_loading || !!is_done;
    acts = !!onClick && !blocked;
    control = (
      <button
        {...attrs}
        {...(is_loading && { "aria-busy": true, "aria-disabled": true })}
        {...(is_done !== undefined && { "data-done": String(is_done) })}
        {...look}
        type={type}
        onClick={blocked ? stop : onClick}
      >
        {is_loading ? (
          // it turns under reduced motion too, where the theme stills
          // --animate-spin: no words beside it say that work is going on
          <LoaderCircle
            aria-hidden="true"
            className="animate-spin [--animate-spin:spin_1s_linear_infinite]"
          />
        ) : is_done ? (
          <Check aria-hidden="true" />
        ) : (
          icon
        )}
      </button>
    );
  }
  if (!tip) return control;
  return (
    <Tooltip
      // under the button a long name wraps 8px clear of each side of the screen
      tip={
        <Content className="max-inline-[calc(100vw-1rem)]">
          {rest["aria-label"]}
        </Content>
      }
      trigger="child"
      side={tip_side}
      close_on_press={acts}
    >
      {control}
    </Tooltip>
  );
}

const stop = (e: MouseEvent) => {
  e.preventDefault();
  e.stopPropagation();
};
