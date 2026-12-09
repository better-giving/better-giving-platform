import { useEffect, useId, useRef, useState } from "react";
import { RichText, to_text } from "#/components/rich-text";

/** how far a cut story shows before "Read the full story": a tall reading
 * block (max-h-120) */
export type TStoryCut = "box";

interface IStory {
  /** portable text */
  json: string;
  /** set when the story is long enough to be cut short; none shows it whole */
  cut?: TStoryCut;
  /** the reading column's type: size, measure, leading and paragraph gap */
  field: string;
}

/** the server render's cap, before the box is measured */
const CAP: Record<TStoryCut, string> = { box: "max-h-120" };

/** the fade over the cut */
const FADE: Record<TStoryCut, string> = { box: "h-24" };

interface IStoryButton {
  open: boolean;
  controls: string;
  on_click: () => void;
}

/** "Read the full story" / "Show less", an underlined link under the story.
 * closing snaps the story back to its cut, which leaves the button far above
 * the viewport: it scrolls back into view, so the reader isn't stranded */
function StoryButton({ open, controls, on_click }: IStoryButton) {
  const button = useRef<HTMLButtonElement>(null);
  const was_open = useRef(false);
  useEffect(() => {
    if (was_open.current && !open) {
      button.current?.scrollIntoView({ block: "nearest" });
    }
    was_open.current = open;
  }, [open]);
  return (
    <button
      ref={button}
      type="button"
      aria-expanded={open}
      aria-controls={controls}
      onClick={on_click}
      className="link min-h-11 self-start font-semibold underline underline-offset-4"
    >
      {open ? "Show less" : "Read the full story"}
    </button>
  );
}

interface ILineStory {
  /** portable text */
  json: string;
  /** the open story's type, as `Story`'s `field` */
  field: string;
  /** the teaser's type: size, measure and leading */
  teaser: string;
}

/** the story cut to its first lines, 4 on a phone and 3 from md, ending in an
 * ellipsis. the teaser is the story's text as one paragraph, so the lines are
 * counted across paragraph breaks and a gap between paragraphs costs none.
 * "Read the full story" shows the rich text whole, links and all. text that
 * already fits shows as the rich text at once, with no button */
export function LineStory({ json, field, teaser }: ILineStory) {
  const body_id = useId();
  const [open, set_open] = useState(false);
  // the server assumes the text runs past the cut; what the box measures decides
  const [overflows, set_overflows] = useState(true);
  const text = to_text(json).replace(/\s+/g, " ").trim();
  const p = useRef<HTMLParagraphElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new story's text re-measures whether it still runs past the cut
  useEffect(() => {
    const el = p.current;
    if (open || !el) return;
    const sync = () => set_overflows(el.scrollHeight > el.clientHeight + 1);
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    return () => observer.disconnect();
  }, [open, text]);

  // text that fits its lines shows as the rich story, so its links stay links;
  // the clamped paragraph stays mounted, unseen and out of flow, to go on
  // measuring (a narrower window can push the text past the cut again)
  const fits = !open && !overflows;
  return (
    <div className="relative flex min-w-0 flex-col">
      {(open || fits) && (
        <div id={body_id}>
          <RichText readOnly content={{ value: json }} classes={{ field }} />
        </div>
      )}
      {!open && (
        <p
          id={fits ? undefined : body_id}
          ref={p}
          aria-hidden={fits || undefined}
          className={`line-clamp-4 md:line-clamp-3 ${teaser} ${fits ? "pointer-events-none invisible absolute inset-x-0 top-0" : ""}`}
        >
          {text}
        </p>
      )}
      {(open || overflows) && (
        <StoryButton
          open={open}
          controls={body_id}
          on_click={() => set_open((x) => !x)}
        />
      )}
    </div>
  );
}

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
      box.style.maxHeight = `${last_line_bottom(box, box.clientHeight)}px`;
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
        <StoryButton
          open={open}
          controls={body_id}
          on_click={() => set_open((x) => !x)}
        />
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
