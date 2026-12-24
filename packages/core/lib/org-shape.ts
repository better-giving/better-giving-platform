/** which of the four public Better Giving page layouts an org's page takes */
export type TOrgLayout = "intro" | "cover" | "article" | "hub";

/** how much room an org's page content takes: sizes, never its text */
export interface IOrgShape {
  story_chars: number;
  tagline_chars: number;
  name_chars: number;
  has_banner: boolean;
  has_logo: boolean;
  campaigns: number;
  /** supporter campaigns: one kind with `campaigns`, counted apart only so a
   * shape can say how many of each there are */
  supporters: number;
  programs: number;
  videos: number;
}

/** a story up to this long, or none, is short */
export const STORY_SHORT_MAX = 320;
/** this many items in total fit one row; more make the page a Hub */
export const ROW_MAX = 3;
/** a name up to this long gets display size; longer steps down a size */
export const NAME_DISPLAY_MAX = 28;
/** past this, a story is cut behind "Read the full story" */
export const STORY_CLAMP = 1200;
/** a Hub shows a jump bar from this many kinds of item */
export const JUMP_BAR_MIN_KINDS = 3;

export const items_total = (s: IOrgShape): number =>
  s.campaigns + s.supporters + s.programs + s.videos;

/** how many kinds of item there are: campaigns and supporter campaigns are
 * one kind, then programs, then videos */
export const kinds_total = (s: IOrgShape): number =>
  Number(s.campaigns + s.supporters > 0) +
  Number(s.programs > 0) +
  Number(s.videos > 0);

/** the layout the size rules give, without Clef. the first row that matches wins */
export function threshold_layout(s: IOrgShape): TOrgLayout {
  const items = items_total(s);
  // a tagline is the hero's, not a story: it doesn't lift an empty page out of intro
  if (s.story_chars === 0 && items === 0) return "intro";
  if (items > ROW_MAX) return "hub";
  if (s.story_chars > STORY_SHORT_MAX) return "article";
  return "cover";
}

/** the layouts this page used to have, and the one each became */
const SUCCESSOR: Record<string, TOrgLayout> = {
  card: "intro",
  poster: "cover",
  letter: "article",
  feature: "hub",
};

type TRetiredName = "card" | "poster" | "letter" | "hub" | "feature";

/** the name a build from before the four layouts knows each by. the loader
 * keeps sending it as `layout` beside `page_layout`, so a tab still running
 * that build keeps rendering (loader contracts are additive-only) */
export const RETIRED_NAME: Record<TOrgLayout, TRetiredName> = {
  intro: "card",
  cover: "poster",
  article: "letter",
  hub: "hub",
};

/** a hub with a long story is what the old build called feature (story beside
 * a give panel), so that build renders it as it did */
export const retired_name = (
  layout: TOrgLayout,
  story_chars = 0
): TRetiredName =>
  layout === "hub" && story_chars > STORY_SHORT_MAX
    ? "feature"
    : RETIRED_NAME[layout];

const LAYOUTS: readonly string[] = ["intro", "cover", "article", "hub"];

/** a stored or cached layout value as one of the four: a retired name maps to
 * its successor, so a page cached before the change doesn't render blank.
 * anything else is unknown, and the caller falls back to the size rules */
export function normalize_layout(value: unknown): TOrgLayout | null {
  if (typeof value !== "string") return null;
  if (LAYOUTS.includes(value)) return value as TOrgLayout;
  return Object.hasOwn(SUCCESSOR, value) ? SUCCESSOR[value] : null;
}
