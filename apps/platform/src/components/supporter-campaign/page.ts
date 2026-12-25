import { to_usd } from "@better-giving/ui/helpers";
import { format_ended_date } from "#/routes/org.$org.$campaign/format";
import {
  type ISupporterPage,
  supporter_page_changes,
  type TSupporterCampaignStatus,
  type TSupporterPageField,
} from "@/campaign/supporter";
import { to_text } from "@/helpers/portable-text";

/** which of `a` and `b` stay, by the longest run they share in order */
function kept(a: string[], b: string[]): { a: boolean[]; b: boolean[] } {
  const keep = { a: a.map(() => false), b: b.map(() => false) };
  let start = 0;
  let a_end = a.length;
  let b_end = b.length;
  while (start < a_end && start < b_end && a[start] === b[start]) {
    keep.a[start] = keep.b[start] = true;
    start++;
  }
  while (a_end > start && b_end > start && a[a_end - 1] === b[b_end - 1]) {
    keep.a[--a_end] = keep.b[--b_end] = true;
  }
  const width = b_end - start + 1;
  const height = a_end - start + 1;
  // longest[i * width + j]: the best run left from a[start + i] and b[start + j] on
  const longest = new Uint16Array(width * height);
  for (let i = height - 2; i >= 0; i--) {
    for (let j = width - 2; j >= 0; j--) {
      const at = i * width + j;
      longest[at] =
        a[start + i] === b[start + j]
          ? longest[at + width + 1] + 1
          : Math.max(longest[at + width], longest[at + 1]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < height - 1 && j < width - 1) {
    const at = i * width + j;
    if (a[start + i] === b[start + j]) {
      keep.a[start + i] = true;
      keep.b[start + j] = true;
      i++;
      j++;
    } else if (longest[at + width] >= longest[at + 1]) i++;
    else j++;
  }
  return keep;
}

export interface IMark {
  text: string;
  changed: boolean;
}

/** both texts cut into kept and changed runs of words; each side's runs join
 * back into that side's text, spaces and paragraphs included */
export function word_marks(
  from: string,
  to: string
): { from: IMark[]; to: IMark[] } {
  // words at even places, the space after each at odd ones
  const cut = (text: string) => text.split(/(\s+)/);
  const a = cut(from);
  const b = cut(to);
  const words = (parts: string[]) => parts.filter((_, i) => i % 2 === 0);
  const keep = kept(words(a), words(b));

  const marks = (parts: string[], keep: boolean[]): IMark[] => {
    const runs: IMark[] = [];
    parts.forEach((text, i) => {
      if (!text) return;
      const word = i >> 1;
      // a space is marked only between two changed words
      const changed = !keep[word] && (i % 2 === 0 || keep[word + 1] === false);
      const last = runs.at(-1);
      if (last?.changed === changed) last.text += text;
      else runs.push({ text, changed });
    });
    return runs;
  };
  return { from: marks(a, keep.a), to: marks(b, keep.b) };
}

const paragraphs = (text: string) =>
  text
    .split(/\n+/)
    .map((x) => x.trim())
    .filter(Boolean);

/** the sentences only one of the two texts has, neighbors in one paragraph
 * joined */
export function sentence_changes(
  from: string,
  to: string
): { removed: string[]; added: string[] } {
  const cut = (text: string) =>
    paragraphs(text).flatMap((p, paragraph) =>
      p.split(/(?<=[.!?]["'”’)]*)\s+/).map((text) => ({ text, paragraph }))
    );
  const a = cut(from);
  const b = cut(to);
  const keep = kept(
    a.map((x) => x.text),
    b.map((x) => x.text)
  );
  const changed = (all: typeof a, keep: boolean[]) => {
    const out: string[] = [];
    all.forEach(({ text, paragraph }, i) => {
      if (keep[i]) return;
      const joins = i > 0 && !keep[i - 1] && all[i - 1].paragraph === paragraph;
      if (joins) out.push(`${out.pop()} ${text}`);
      else out.push(text);
    });
    return out;
  };
  return { removed: changed(a, keep.a), added: changed(b, keep.b) };
}

/** one side of a changed field: its lines, or words for having none */
export type TChangeValue =
  | { lines: string[]; empty?: string }
  | { photo: string | null };

export interface IChangeRow {
  label: string;
  from: TChangeValue;
  to: TChangeValue;
}

const FIELD_LABEL: Record<TSupporterPageField, string> = {
  name: "Name",
  slug: "Campaign link",
  story: "Story",
  videos: "Videos",
  banner: "Photo",
  goal: "Goal",
  ends_at: "End date",
  increments: "Suggested amounts",
};

const NONE = "None";

/** dollars, with cents only when there are some */
export const amount = (n: number) => to_usd(n, Number.isInteger(n) ? 0 : 2);

/** a suggested amount and what it pays for, on one line */
export const increment_line = (x: { value: string; label: string }) =>
  `${amount(Number(x.value))} ${x.label}`.trim();

const LINES: Record<
  Exclude<TSupporterPageField, "banner" | "story">,
  (page: ISupporterPage) => string[]
> = {
  name: (p) => [p.name],
  slug: (p) => [p.slug],
  videos: (p) => p.videos,
  goal: (p) => {
    if (p.target_smart) return ["Smart milestones"];
    return p.target_number === null ? [] : [amount(p.target_number)];
  },
  ends_at: (p) => (p.ends_at ? [format_ended_date(p.ends_at)] : []),
  increments: (p) => p.increments.map(increment_line),
};

function story_row(from: string, to: string): Omit<IChangeRow, "label"> {
  const { removed, added } = sentence_changes(from, to);
  if (removed.length === 0 && added.length === 0) {
    return {
      from: { lines: [], empty: "Same words" },
      to: { lines: [], empty: "Formatting changed" },
    };
  }
  return {
    from: removed.length
      ? { lines: removed }
      : { lines: [], empty: "Not on the live page" },
    to: added.length ? { lines: added } : { lines: [], empty: "Removed" },
  };
}

/** a row for each field two versions differ in, in the form's order but for the
 * story: it is the longest, so it comes last. the story gives its changed
 * sentences, or all of both versions with `whole_story` */
export function change_rows(
  from: ISupporterPage,
  to: ISupporterPage,
  opts: { host_image: string | null; whole_story?: boolean }
): IChangeRow[] {
  const fields = supporter_page_changes(from, to);
  const in_order = [
    ...fields.filter((x) => x !== "story"),
    ...fields.filter((x) => x === "story"),
  ];
  return in_order.map((field) => {
    const label = FIELD_LABEL[field];
    if (field === "banner") {
      const photo = (p: ISupporterPage) => ({
        photo: p.banner ?? opts.host_image,
      });
      return { label, from: photo(from), to: photo(to) };
    }
    if (field === "story") {
      const a = to_text(from.story);
      const b = to_text(to.story);
      if (!opts.whole_story || a === b) return { label, ...story_row(a, b) };
      return {
        label,
        from: { lines: paragraphs(a) },
        to: { lines: paragraphs(b) },
      };
    }
    const lines = (p: ISupporterPage) => {
      const x = LINES[field](p);
      return { lines: x.length ? x : [NONE] };
    };
    return { label, from: lines(from), to: lines(to) };
  });
}

export interface IStatusBadge {
  label: string;
  variant: "neutral" | "success" | "warning" | "destructive" | "outline";
}

const LIVE: IStatusBadge = { label: "Live", variant: "success" };
const BADGES: Record<TSupporterCampaignStatus, IStatusBadge[]> = {
  draft: [{ label: "Draft", variant: "neutral" }],
  waiting: [{ label: "Waiting for approval", variant: "warning" }],
  declined: [{ label: "Declined", variant: "destructive" }],
  live: [LIVE],
  changes_waiting: [LIVE, { label: "Changes waiting", variant: "warning" }],
  ended: [{ label: "Ended", variant: "outline" }],
};
export const status_badges = (status: TSupporterCampaignStatus) =>
  BADGES[status];

/** who ended a campaign and when, as its supporter reads it */
export function ended_title(
  ended: { by: "npo" | "supporter" | "date"; at: string },
  npo_name: string
): string {
  const on = `on ${format_ended_date(ended.at)}`;
  if (ended.by === "date") return `This campaign ended ${on}`;
  const who = ended.by === "npo" ? npo_name : "You";
  return `${who} ended this campaign ${on}`;
}
