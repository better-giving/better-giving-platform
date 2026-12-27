import { ExternalLink } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

/** full literal class strings, never composed: tailwind v4 is a jit over
 *  source text. the look of the `link` utility (the link ink, the next step
 *  hovered, an underline 2px off the text hovered and focused, the ring 2px
 *  outside), with the next step pressed too. */
const link =
  "rounded text-(--link) underline-offset-2 hover:text-(--link-hover) hover:underline active:text-(--link-hover) focus-visible:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/** U+2060: no line break before the cue that follows a node label */
const WORD_JOINER = String.fromCharCode(0x2060);

/** the last word, the cue and the hidden text never break apart */
const tail = "whitespace-nowrap";

/** 1em, hung .125em below the baseline, .25em after the word; svg is
 *  display: block in tailwind's base, so it is made inline here */
const cue = "ms-[.25em] inline size-[1em] align-[-.125em]";

type Props = Omit<
  ComponentProps<"a">,
  | "href"
  | "target"
  | "rel"
  | "className"
  | "download"
  | "aria-label"
  | "aria-labelledby"
  | "children"
> & {
  href: `http://${string}` | `https://${string}`;
  /** a string keeps its last word with the cue; a node is followed by the cue. */
  children: ReactNode;
  /** appended last. */
  classes?: string;
};

/** an anchor that leaves the app: it opens a new tab, says so in its name,
 *  and shows a 1em external-link cue after its text. */
export function ExtLink({ classes = "", children, ...rest }: Props) {
  const hidden = <span className="sr-only">, opens in a new tab</span>;
  const icon = <ExternalLink aria-hidden="true" className={cue} />;
  const text = typeof children === "string" ? children.trimEnd() : null;
  const at = text === null ? -1 : text.lastIndexOf(" ");
  return (
    <a
      {...rest}
      // set after the spread: nothing a caller passes changes where it opens
      // or what it is called (the type omits them; JSX does not check a
      // hyphenated name, so the two aria ones are dropped here too)
      target="_blank"
      rel="noopener noreferrer"
      aria-label={undefined}
      aria-labelledby={undefined}
      className={`${link} ${classes}`}
    >
      {text === null ? (
        <>
          {children}
          {WORD_JOINER}
          {icon}
          {hidden}
        </>
      ) : (
        <>
          {at > 0 && `${text.slice(0, at)} `}
          <span className={tail}>
            {text.slice(at + 1)}
            {icon}
            {hidden}
          </span>
        </>
      )}
    </a>
  );
}
