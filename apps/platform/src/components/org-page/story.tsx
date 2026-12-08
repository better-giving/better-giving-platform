import { useEffect, useId, useRef, useState } from "react";
import { RichText } from "#/components/rich-text";

/** how far a cut story shows before "Read the full story": `box` is a tall
 * reading block (max-h-120), `lines` its first three lines */
export type TStoryCut = "box" | "lines";

interface IStory {
  /** portable text */
  json: string;
  /** set when the story is long enough to be cut short; none shows it whole */
  cut?: TStoryCut;
  /** the reading column's type: size, measure, leading and paragraph gap */
  field: string;
}

/** the server render's cap, before the box is measured */
const CAP: Record<TStoryCut, string> = {
  box: "max-h-120",
  lines: "max-h-24",
};

/** the fade over the cut: a tall block's, and a three-line teaser's */
const FADE: Record<TStoryCut, string> = {
  box: "h-24",
  lines: "h-8",
};

/** the org's story. cut short, it ends on its last whole line under a fade,
 * with "Read the full story" under it */
export function Story({ json, cut, field }: IStory) {
  const body_id = useId();
  const [open, set_open] = useState(false);
  // past the cut by characters, yet a wide column can still fit it all: what
  // the box measures decides the fade and the button. the server assumes a cut
  const [overflows, set_overflows] = useState(true);
  const clamped = !!cut && !open;
  const body = useRef<HTMLDivElement>(null);
  const fade = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const was_open = useRef(false);

  // closing snaps the box back to its cut, which leaves the button far above
  // the viewport: bring it back into view, so the reader isn't stranded
  useEffect(() => {
    if (was_open.current && !open) {
      button.current?.scrollIntoView({ block: "nearest" });
    }
    was_open.current = open;
  }, [open]);

  // overflow hides the rest from the eye alone: a link under the fade or past
  // it would still take focus, and scroll the box rather than open it
  // biome-ignore lint/correctness/useExhaustiveDependencies: json brings new links and overflows mounts or drops the fade, and either moves the line links are cut at
  useEffect(() => {
    const box = body.current;
    if (!box) return;
    const links = Array.from(box.querySelectorAll("a"));
    if (!clamped) {
      box.style.maxHeight = "";
      for (const a of links) a.inert = false;
      return;
    }
    const sync = () => {
      // the cut moves up to the last whole line under the cap, so the fade
      // never ends through a line's glyphs
      box.style.maxHeight = "";
      const cap = cut === "lines" ? three_lines(box) : box.clientHeight;
      box.style.maxHeight = `${last_line_bottom(box, cap)}px`;
      set_overflows(box.scrollHeight > box.clientHeight);
      const limit = fade.current
        ? fade.current.getBoundingClientRect().top
        : box.getBoundingClientRect().bottom;
      for (const a of links) a.inert = a.getBoundingClientRect().bottom > limit;
    };
    sync();
    // the box's own size, and the text's as it reflows inside it
    const observer = new ResizeObserver(sync);
    observer.observe(box);
    if (box.firstElementChild) observer.observe(box.firstElementChild);
    return () => observer.disconnect();
  }, [clamped, overflows, json, cut]);

  return (
    <div className="flex min-w-0 flex-col">
      {/* no gap over the button: while cut, the fade is the gap */}
      <div
        id={body_id}
        ref={body}
        className={cut ? story_box(open, CAP[cut]) : ""}
      >
        <RichText readOnly content={{ value: json }} classes={{ field }} />
        {cut && overflows && (
          <div
            ref={fade}
            aria-hidden
            className={`pointer-events-none absolute inset-x-0 bottom-0 bg-linear-to-b from-transparent to-background ${FADE[cut]} ${open ? "opacity-0 transition-opacity duration-slow ease-in" : ""}`}
          />
        )}
      </div>
      {cut && (open || overflows) && (
        <button
          ref={button}
          type="button"
          aria-expanded={open}
          aria-controls={body_id}
          onClick={() => set_open((x) => !x)}
          className="link min-h-11 self-start font-bold"
        >
          {open ? "Show less" : "Read the full story"}
        </button>
      )}
    </div>
  );
}

/** a story past its cut. opening grows the box to its content's height
 * where `interpolate-size` is supported, and snaps where it is not; closing
 * snaps, since the cut is measured against the box at rest. open, it clips
 * the block axis alone, so a link's focus ring at the column's edge shows */
function story_box(open: boolean, cap: string): string {
  return open
    ? "relative max-h-max overflow-y-clip transition-[max-height] duration-slow ease-out [interpolate-size:allow-keywords]"
    : `relative overflow-hidden ${cap}`;
}

/** three of the first text block's lines, plus half a pixel for rounding */
function three_lines(box: HTMLElement): number {
  const first = box.querySelector("p, li, h2, h3, h4") ?? box;
  const line = Number.parseFloat(getComputedStyle(first).lineHeight);
  return Number.isNaN(line) ? box.clientHeight : line * 3 + 0.5;
}

/** the bottom of the last whole line that ends within `cap` of `box`'s top,
 * measured from that top. lines are counted down each block that holds text,
 * in steps of its line height */
function last_line_bottom(box: HTMLElement, cap: number): number {
  const top = box.getBoundingClientRect().top;
  const texts = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  const blocks = new Set<HTMLElement>();
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    if (!node.textContent?.trim()) continue;
    let el = node.parentElement;
    while (
      el &&
      el !== box &&
      getComputedStyle(el).display.startsWith("inline")
    ) {
      el = el.parentElement;
    }
    if (el && el !== box) blocks.add(el);
  }
  let end = 0;
  for (const block of blocks) {
    const r = block.getBoundingClientRect();
    if (r.top - top >= cap) break;
    const line = Number.parseFloat(getComputedStyle(block).lineHeight);
    if (Number.isNaN(line) || line <= 0) continue;
    const fit = Math.min(
      Math.round(r.height / line),
      Math.floor((cap - (r.top - top) + 0.5) / line)
    );
    if (fit > 0) end = r.top - top + fit * line;
  }
  return end || cap;
}
