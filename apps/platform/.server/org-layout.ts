import {
  type IOrgShape,
  items_total,
  JUMP_BAR_MIN_KINDS,
  normalize_layout,
  ROW_MAX,
  STORY_CLAMP,
  STORY_SHORT_MAX,
  type TOrgLayout,
  threshold_layout,
} from "@/org-shape";
import { type IClefChoice, clef_choice } from "./clef";

const LAYOUT_QUESTION: IClefChoice<TOrgLayout> = {
  instructions:
    "Which layout should this nonprofit's Better Giving page use, given how much room its content takes? Story length is plain-text characters. Items are its campaigns (supporter campaigns included, as one kind), programs and videos together; a kind is one of campaigns, programs, videos. The logo lives in the page header in every layout; banner, tagline and name length shape the page inside any layout, not the choice between them. The first matching option wins.",
  criteria: {
    intro:
      "no story at all and 0 items: one card with the name, tagline, details and Donate",
    hub: `${ROW_MAX + 1} or more items in total, whatever the story: name, tagline and Donate first, then one section per kind, with a jump bar from ${JUMP_BAR_MIN_KINDS} kinds and a story over ${STORY_SHORT_MAX} characters cut to a few lines`,
    article: `a story longer than ${STORY_SHORT_MAX} characters and 0–${ROW_MAX} items in total: one column at the page's full width from the header's left edge, with a large lead and the story text held to a reading measure, the story cut behind "Read the full story" past ${STORY_CLAMP} characters`,
    cover: `everything else, a story up to ${STORY_SHORT_MAX} characters (or none) and 0–${ROW_MAX} items in total (at least one item when there is no story): a banner across the top (a quiet band when there is none), then one column: who they are, Donate, why, and what to give to`,
  },
};

type TPick = { layout: TOrgLayout; by: "clef" | "threshold" };

interface IPickerOpts {
  /** shapes remembered; past this the oldest answer goes first */
  max?: number;
  ttl_ms?: number;
  now?: () => number;
}

/**
 * Clef picks the layout from the measures; with no answer from Clef (unbound,
 * timeout, error), the size rules do for that render. Clef's answer is kept per
 * shape so the same shape renders the same layout on every render this server
 * instance serves; a fallback is never kept, so the next render asks Clef again.
 */
export function make_layout_picker({
  max = 500,
  ttl_ms = 24 * 60 * 60 * 1000,
  now = Date.now,
}: IPickerOpts = {}) {
  const answers = new Map<string, { layout: TOrgLayout; at: number }>();
  // renders of one shape that overlap share one question, so they can't get
  // two answers or pay for two calls
  const asking = new Map<string, Promise<TOrgLayout | null>>();

  const ask = async (key: string, shape: IOrgShape) => {
    // spread: an interface has no index signature, so isn't a Record
    // a retired name maps to its successor, so no answer can leave a page blank
    const answer = normalize_layout(
      await clef_choice({ ...shape }, LAYOUT_QUESTION)
    );
    // intro has no story or item slot: taking it for an org with either would hide them
    const layout =
      answer === "intro" && (shape.story_chars > 0 || items_total(shape) > 0)
        ? null
        : answer;
    if (!layout) return null;
    if (answers.size >= max) {
      // a Map iterates in insertion order, so the first key is the oldest
      answers.delete(answers.keys().next().value as string);
    }
    answers.set(key, { layout, at: now() });
    return layout;
  };

  return async function pick_layout(shape: IOrgShape): Promise<TPick> {
    const key = shape_key(shape);
    const kept = answers.get(key);
    // read back through the four: an answer kept under an old name still lands
    const kept_layout = normalize_layout(kept?.layout);
    if (kept && kept_layout && now() - kept.at < ttl_ms) {
      return { layout: kept_layout, by: "clef" };
    }
    answers.delete(key);

    let pending = asking.get(key);
    if (!pending) {
      pending = ask(key, shape).finally(() => asking.delete(key));
      asking.set(key, pending);
    }
    const layout = await pending;
    if (!layout) return { layout: threshold_layout(shape), by: "threshold" };
    return { layout, by: "clef" };
  };
}

/** the shape as a string, its keys sorted so key order can't split one shape */
const shape_key = (shape: IOrgShape) =>
  JSON.stringify(shape, Object.keys(shape).sort());

export const pick_layout = make_layout_picker();
