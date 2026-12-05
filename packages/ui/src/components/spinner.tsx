type Size = "sm" | "md";

/** every class a whole literal in this file: tailwind v4 is a jit over source
 *  text. forced colors repaint ring and arc one color, which leaves a
 *  turning ring that looks still: the spinner opts out and takes the system
 *  inks. */
const ring =
  "inline-block shrink-0 animate-spinner rounded-full border-2 border-gray-6 border-bs-primary forced-colors:forced-color-adjust-none forced-colors:border-[CanvasText] forced-colors:border-bs-[Highlight]";
const size_class: Record<Size, string> = {
  sm: `size-3.5 ${ring}`,
  md: `size-5 ${ring}`,
};

type Props = {
  /** `md` is 20px, `sm` 14px. @default "md" */
  size?: Size;
  /** appended last. */
  classes?: string;
};

/** a busy ring: a gray-6 ring with a primary arc turning every 0.8s. it is
 *  aria-hidden: the line beside it, in a `role="status"`, is what is read. it
 *  stands still under reduced motion (--animate-spinner, theme.css). */
export function Spinner({ size = "md", classes = "" }: Props) {
  return (
    <span aria-hidden="true" className={`${size_class[size]} ${classes}`} />
  );
}
