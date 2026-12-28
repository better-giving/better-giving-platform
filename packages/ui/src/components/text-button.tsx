import { Check, LoaderCircle } from "lucide-react";
import type { ComponentProps, MouseEvent, ReactNode } from "react";

type Tone = "neutral" | "primary" | "destructive";
type Size = "inherit" | "xs" | "sm" | "base" | "lg";

/** full literal class strings, never composed: tailwind v4 is a jit over
 *  source text. each tone is a rest ink and the next step of the same role
 *  hovered and pressed; nothing underlines, since only a link does. */
const tone_class: Record<Tone, string> = {
  neutral:
    "text-gray-11 hover:not-disabled:not-aria-disabled:not-aria-busy:not-data-[done=true]:text-gray-12 active:not-disabled:not-aria-disabled:not-aria-busy:not-data-[done=true]:text-gray-12",
  primary:
    "text-(--link) hover:not-disabled:not-aria-disabled:not-aria-busy:not-data-[done=true]:text-(--link-hover) active:not-disabled:not-aria-disabled:not-aria-busy:not-data-[done=true]:text-(--link-hover)",
  destructive:
    "text-destructive-subtle-fg hover:not-disabled:not-aria-disabled:not-aria-busy:not-data-[done=true]:text-destructive-12 active:not-disabled:not-aria-disabled:not-aria-busy:not-data-[done=true]:text-destructive-12",
};

/** `inherit` takes the size and line of the text around it */
const size_class: Record<Size, string> = {
  inherit: "",
  xs: "text-xs",
  sm: "text-sm",
  base: "text-base",
  lg: "text-lg",
};

/** the hit area is a ::after one line tall plus what --ds-hit-target needs
 *  (24px, 44px on a coarse pointer), and at least that wide, centred on the
 *  label; the drawn box and the line it sits in keep their size. */
const base = [
  "relative inline-block cursor-pointer rounded font-semibold transition-colors duration-fast",
  "after:absolute after:inset-y-[calc((1lh-var(--ds-hit-target))/2)] after:inset-x-[min(0px,calc((100%-var(--ds-hit-target))/2))]",
  "active:not-disabled:not-aria-disabled:not-aria-busy:not-data-[done=true]:translate-y-px",
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
  "disabled:cursor-not-allowed disabled:opacity-60 aria-disabled:cursor-not-allowed aria-disabled:opacity-60",
  "aria-busy:pointer-events-none aria-busy:text-gray-11",
  "data-[done=true]:pointer-events-none data-[done=true]:text-success-subtle-fg",
  "[&>svg]:me-1 [&>svg]:inline [&>svg]:size-[1em] [&>svg]:align-middle",
].join(" ");

type Props = Omit<ComponentProps<"button">, "className" | "children"> & {
  /** @default "neutral" */
  tone?: Tone;
  /** @default "inherit" */
  size?: Size;
  /** in flight: a turning glyph and `loading_text`, gray-11, focus kept
   *  (`aria-busy` and `aria-disabled`, not `disabled`). */
  is_loading?: boolean;
  /** the in-flight label, an "…" form of the action ("Archiving…").
   *  @default "Working…" */
  loading_text?: string;
  /** the work succeeded: success ink and a check before `children`, which
   *  the caller swaps for the done label. hold it 2000ms. */
  is_done?: boolean;
  /** appended last. */
  classes?: string;
  children: ReactNode;
};

/** an action drawn as text: no fill, edge or padding, the font of the text
 *  around it at weight 600. it acts; a link that navigates is an `<a href>`. */
export function TextButton({
  tone = "neutral",
  size = "inherit",
  is_loading = false,
  loading_text = "Working…",
  is_done,
  classes = "",
  children,
  type = "button",
  onClick,
  ...rest
}: Props) {
  // aria-disabled keeps focus and the pointer, so a reason can still be shown;
  // the click (and a submit) is stopped here, as it is in flight and while done
  const off =
    rest["aria-disabled"] === true || rest["aria-disabled"] === "true";
  const blocked = off || is_loading || !!is_done;
  return (
    <button
      {...rest}
      {...(is_loading && { "aria-busy": true, "aria-disabled": true })}
      {...(is_done !== undefined && { "data-done": String(is_done) })}
      type={type}
      onClick={blocked ? stop : onClick}
      className={`${base} ${tone_class[tone]} ${size_class[size]} ${classes}`}
    >
      {is_loading ? (
        <>
          <LoaderCircle aria-hidden="true" className="animate-spin" />
          {loading_text}
        </>
      ) : (
        <>
          {is_done && <Check aria-hidden="true" />}
          {children}
        </>
      )}
    </button>
  );
}

const stop = (e: MouseEvent) => {
  e.preventDefault();
  e.stopPropagation();
};
