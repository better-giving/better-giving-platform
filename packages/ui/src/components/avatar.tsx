import { UserRound } from "lucide-react";
import { type ComponentProps, type ReactNode, useState } from "react";

type Size = "xs" | "sm" | "md" | "lg" | "lg-plus" | "xl" | "2xl";
/** the sizes that draw initials, a glyph, a hairline and take a control form */
type Roomy = Exclude<Size, "xs">;

/** full literal class strings, never composed: tailwind v4 is a jit over
 *  source text. each size also sets what a group reads: --avatar-overlap, how
 *  far each avatar sits over the one before it, and --avatar-ring-w, the width
 *  of the ring it draws there. two letters need more room than `sm` has, so a
 *  group overlaps it by an eighth, not a quarter, and draws them at 10px. */
const size_class: Record<Size, string> = {
  xs: "size-(--avatar-size) [--avatar-size:calc(var(--spacing)*3.5)] [--avatar-overlap:calc(var(--avatar-size)*0.25)] [--avatar-ring-w:1.5px]",
  sm: "size-(--avatar-size) [--avatar-size:calc(var(--spacing)*6)] [--avatar-overlap:calc(var(--avatar-size)*0.125)] [--avatar-ring-w:2px] text-xs in-data-avatar-group:text-2xs",
  md: "size-(--avatar-size) [--avatar-size:calc(var(--spacing)*8)] [--avatar-overlap:calc(var(--avatar-size)*0.25)] [--avatar-ring-w:2px] text-xs",
  lg: "size-(--avatar-size) [--avatar-size:calc(var(--spacing)*10)] [--avatar-overlap:calc(var(--avatar-size)*0.25)] [--avatar-ring-w:2px] text-sm",
  "lg-plus":
    "size-(--avatar-size) [--avatar-size:calc(var(--spacing)*12)] [--avatar-overlap:calc(var(--avatar-size)*0.25)] [--avatar-ring-w:2px] text-base",
  xl: "size-(--avatar-size) [--avatar-size:calc(var(--spacing)*16)] [--avatar-overlap:calc(var(--avatar-size)*0.25)] [--avatar-ring-w:2px] text-xl",
  "2xl":
    "size-(--avatar-size) [--avatar-size:calc(var(--spacing)*24)] [--avatar-overlap:calc(var(--avatar-size)*0.25)] [--avatar-ring-w:2px] text-3xl",
};
/** the square tile: the control corner up to 48px, the card corner above */
const square_class: Record<Size, string> = {
  xs: "rounded",
  sm: "rounded",
  md: "rounded",
  lg: "rounded",
  "lg-plus": "rounded",
  xl: "rounded-card",
  "2xl": "rounded-card",
};

const base =
  "relative inline-grid shrink-0 place-items-center-safe align-middle font-body leading-none font-bold uppercase [&>svg]:size-[55%]";
const ink = "bg-secondary text-accent-12";
const logo_ink = "border border-hairline bg-gray-1 text-accent-12";
/** the xs tile: no hairline, which would eat 2px of 14; the group's ring
 *  separates the discs */
const xs_ink = "bg-gray-1 text-accent-12";
/** a button or a link: the secondary hover and press, held open while its
 *  menu is (a Highlight ring under forced colors, which drop the fill), the
 *  ring, and a hit area grown to --ds-hit-target */
const interactive =
  "cursor-pointer transition-colors duration-fast hover:not-aria-expanded:bg-secondary-hover active:bg-secondary-active aria-expanded:bg-secondary-active focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring forced-colors:aria-expanded:outline-2 forced-colors:aria-expanded:outline-offset-2 forced-colors:aria-expanded:outline-[Highlight] after:absolute after:inset-[min(0px,calc((100%-var(--ds-hit-target))/2))]";
const image =
  "absolute size-full rounded-[inherit] object-cover data-[logo]:bg-inherit data-[logo]:object-contain";
/** on a tile with a hairline the image lies over it with a clear edge of its
 *  own, so its corner is the tile's inner one whatever radius the tile has;
 *  without the edge a sliver of fill shows in each corner. the auto margin
 *  centers it: at a fractional pixel ratio the browser draws a 1px edge thinner
 *  than 1px, and a box sized in px would cover the hairline */
const framed_image =
  "box-content -inset-px m-auto border border-transparent bg-clip-padding";

type Look = {
  /** the person or organization; its initials are the fallback. without one
   *  the avatar draws a user-round glyph and is decorative. at `xs` it only
   *  names the image. */
  name?: string;
  /** a photo or logo that fills the avatar; the initials show behind it
   *  while it loads and if it fails, except on a `logo` tile, whose filled
   *  image covers them while it loads (at `xs` there are none: an empty
   *  disc). */
  src?: string;
  /** @default "circle" */
  shape?: "circle" | "square";
  /** appended last. */
  classes?: string;
};

/** the sizes with initials, a glyph and a hairline on a logo tile */
type Roomy_look = {
  /** @default "md" (32px) */
  size?: Roomy;
  /** a logo tile: the page fill with a hairline, the image contained. */
  logo?: boolean;
};

/** 14px, only for a logo, a flag or a coin mark in a compact control: always
 *  the logo tile, never initials or a glyph, no hairline. a failed image
 *  leaves the empty tile, so give it an image or leave the avatar out. */
type Xs_look = { size: "xs"; logo: true };

type Props = Look &
  (
    | ({
        as?: "span";
        /** beside a visible name: aria-hidden, nothing read twice. */
        decorative?: boolean;
      } & (Roomy_look | Xs_look) &
        Omit<ComponentProps<"span">, "className" | "children">)
    | ({ as: "button"; decorative?: never } & Roomy_look &
        Omit<ComponentProps<"button">, "className" | "children">)
    | ({ as: "a"; href: string; decorative?: never } & Roomy_look &
        Omit<ComponentProps<"a">, "className" | "children">)
  );

/** the first letter of the first and the last word */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "";
  const first = [...words[0]][0] ?? "";
  const last = words.length > 1 ? ([...words[words.length - 1]][0] ?? "") : "";
  return first + last;
}

/** a person or an organization: a photo, a logo, or their initials on
 *  --secondary. informative it is an image named by `name`; as a button or a
 *  link it is that control, named by its `aria-label` or the name. */
export function Avatar(props: Props) {
  const {
    name,
    src,
    size = "md",
    shape = "circle",
    logo: is_logo = false,
    classes = "",
  } = props;
  const [failed, set_failed] = useState<string | null>(null);
  const drawn_src = src && failed !== src ? src : undefined;

  const is_xs = size === "xs";
  const face: ReactNode = (
    <>
      {is_xs ? null : name ? (
        <span aria-hidden="true">{initials(name)}</span>
      ) : (
        <UserRound aria-hidden="true" />
      )}
      {drawn_src && (
        <img
          src={drawn_src}
          alt=""
          data-logo={is_logo || undefined}
          className={`${image} ${is_logo && !is_xs ? framed_image : "inset-0"}`}
          onError={() => set_failed(drawn_src)}
          // an image that failed before hydration fired its error unheard
          ref={(el) => {
            if (el?.complete && el.naturalWidth === 0) set_failed(drawn_src);
          }}
        />
      )}
    </>
  );
  const cls = [
    base,
    size_class[size],
    shape === "square" ? square_class[size] : "rounded-full",
    is_xs ? xs_ink : is_logo ? logo_ink : ink,
    props.as === "button" || props.as === "a" ? interactive : "",
    classes,
  ]
    .filter(Boolean)
    .join(" ");

  if (props.as === "button") {
    const {
      as: _a,
      name: _n,
      src: _s,
      size: _z,
      shape: _h,
      logo: _l,
      classes: _c,
      decorative: _d,
      type = "button",
      ...rest
    } = props;
    return (
      <button
        type={type}
        aria-label={rest["aria-label"] ?? name}
        {...rest}
        className={cls}
      >
        {face}
      </button>
    );
  }
  if (props.as === "a") {
    const {
      as: _a,
      name: _n,
      src: _s,
      size: _z,
      shape: _h,
      logo: _l,
      classes: _c,
      decorative: _d,
      href,
      ...rest
    } = props;
    return (
      <a
        href={href}
        aria-label={rest["aria-label"] ?? name}
        {...rest}
        className={cls}
      >
        {face}
      </a>
    );
  }
  const {
    as: _a,
    name: _n,
    src: _s,
    size: _z,
    shape: _h,
    logo: _l,
    classes: _c,
    decorative = false,
    ...rest
  } = props;
  const named = !!name && !decorative;
  return (
    <span
      {...(named
        ? { role: "img", "aria-label": name }
        : { "aria-hidden": true })}
      {...rest}
      className={cls}
    >
      {face}
    </span>
  );
}

type GroupProps = Omit<
  ComponentProps<"span">,
  "className" | "aria-label" | "aria-hidden"
> &
  (
    | {
        /** names the group for a reader: "Maya Reyes, Dan Ortiz and 11 more
         *  supporters". */
        "aria-label": string;
        "aria-hidden"?: false | "false";
      }
    | {
        /** a group inside a control, named by the control. */
        "aria-hidden": true | "true";
        "aria-label"?: never;
      }
  ) & {
    /** the ring between overlapping avatars is the surface they sit on:
     *  `--background`, or `--card` on a card. unset, the ring reads
     *  `--avatar-ring-on` from the host (a pill, a primary button whose fill
     *  changes by state) and falls back to `--background`. */
    on?: "background" | "card";
    /** appended last. */
    classes?: string;
  } & (
    | {
        /** the chip's size; give it the avatars' own. @default "md" */
        size?: Roomy;
        /** how many more there are than the avatars shown: a "+N" chip,
         *  hidden from the reader (the label says it). none at 0. */
        more?: number;
      }
    | {
        /** the avatars' size: `xs` (14px, a 1.5px ring) has no chip, so `more` is refused. */
        size: "xs";
        more?: never;
      }
  );

const ring_on = {
  background: "[--avatar-ring-on:var(--background)]",
  card: "[--avatar-ring-on:var(--card)]",
};

/** a stack of avatars, each overlapping the one before it, a ring of the
 *  surface between them, and an overflow chip at the end. initials and glyphs
 *  center in the part the next avatar leaves uncovered. under forced colors,
 *  which drop shadows, each avatar gets a hairline outline. */
export function AvatarGroup({
  more = 0,
  size = "md",
  on,
  classes = "",
  children,
  ...rest
}: GroupProps) {
  const hidden = rest["aria-hidden"] === true || rest["aria-hidden"] === "true";
  return (
    <span
      role={hidden ? undefined : "group"}
      {...rest}
      data-avatar-group
      className={`inline-flex items-center-safe align-middle ${on ? ring_on[on] : ""} *:ring-(length:--avatar-ring-w) *:ring-[color:var(--avatar-ring-on,var(--background))] *:not-first:-ms-(--avatar-overlap) [&>:not(:last-child)>:not(img)]:me-[calc(var(--avatar-overlap)+var(--avatar-ring-w))] forced-colors:*:outline-1 forced-colors:*:outline-[CanvasText] ${classes}`}
    >
      {children}
      {more > 0 && (
        <span
          aria-hidden="true"
          className={`${base} ${size_class[size]} rounded-full bg-gray-3 text-gray-12`}
        >
          +{more}
        </span>
      )}
    </span>
  );
}
