import {
  CircleCheck,
  Info,
  type LucideIcon,
  Printer,
  RotateCcw,
  TriangleAlert,
} from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Badge } from "./badge";
import { Button } from "./button";
import { Card, CardBody, CardHeader } from "./card";

/** one question: its id is what persists, so rename an id and the tick is
 *  dropped on the next restore. */
export type ChecklistItem = {
  id: string;
  text: string;
  /** a flagged item: the badge before its text, and the tally counts it. */
  flag?: boolean;
  /** a line under the text, `text-xs` gray-11. */
  note?: string;
};
export type ChecklistSection = {
  id: string;
  title: string;
  /** the line under the title. */
  sub?: string;
  items: ChecklistItem[];
};

/** the four verdicts, in the order they are checked: nothing ticked; a
 *  flagged item unticked; every flagged item ticked with items left; all. */
export type Tier = "empty" | "gaps" | "flags_clear" | "done";
export type Tone = "neutral" | "warning" | "success";

export type ChecklistWords = {
  /** the flag badge, on each flagged item and in the legend. */
  flag: string;
  /** the legend's sentence after the badge. */
  legend: string;
  /** the status card's accessible name. */
  score: string;
  /** the words after the ticked figure, given the number of items. */
  count: (total: number) => string;
  /** each tier's headline, and a line under it when the app has a fact to
   *  add. */
  verdict: Record<Tier, { headline: string; sub?: string }>;
  /** the tally while nothing is ticked: the flagged items to check. */
  to_check: (flag_total: number) => string;
  /** the tally while a flagged item is unticked. */
  unchecked: (missing: number) => string;
  /** the tally once every flagged item is ticked. */
  clear: string;
  print: string;
  reset: string;
  /** the confirm line's question, given the ticks it would clear. */
  confirm: (done: number) => string;
  /** the confirm line's accessible name. */
  confirm_label: string;
  clear_all: string;
  keep: string;
};

const items_word = (n: number) => `priority item${n === 1 ? "" : "s"}`;

/** the item's own words: neutral, for any list. an app passes its own
 *  through `words`. */
export const DEFAULT_WORDS: ChecklistWords = {
  flag: "Priority",
  legend: "If you can't check one, find out why.",
  score: "Your score",
  count: (total) => `of ${total} checked`,
  verdict: {
    empty: { headline: "Start ticking boxes" },
    gaps: { headline: "Gaps to raise" },
    flags_clear: { headline: "No red flags, with a few items left" },
    done: { headline: "Every item checked" },
  },
  to_check: (n) => `${n} ${items_word(n)} to check`,
  unchecked: (n) => `${n} ${items_word(n)} unchecked`,
  clear: "All priority items clear",
  print: "Print or save as PDF",
  reset: "Reset all",
  confirm: (n) =>
    n === 1
      ? "Clear your 1 tick? This can't be undone."
      : `Clear all ${n} ticks? This can't be undone.`,
  confirm_label: "Confirm reset",
  clear_all: "Clear all ticks",
  keep: "Keep my ticks",
};

export type WordsOverride = Partial<Omit<ChecklistWords, "verdict">> & {
  verdict?: Partial<ChecklistWords["verdict"]>;
};

const merged = (words: WordsOverride = {}): ChecklistWords => ({
  ...DEFAULT_WORDS,
  ...words,
  verdict: { ...DEFAULT_WORDS.verdict, ...words.verdict },
});

/** the tier and its tone from the ticks: `done` of `total` ticked,
 *  `flags_done` of them flagged, of `flag_total` flagged in all. */
export function verdict_for(
  done: number,
  flags_done: number,
  total: number,
  flag_total: number
): { tier: Tier; tone: Tone; missing: number } {
  const missing = flag_total - flags_done;
  if (done === 0) return { tier: "empty", tone: "neutral", missing };
  if (missing > 0) return { tier: "gaps", tone: "warning", missing };
  if (done < total) return { tier: "flags_clear", tone: "success", missing };
  return { tier: "done", tone: "success", missing };
}

/** the bar's width: the share ticked to one decimal, `"32.1%"`. */
export const bar_width = (done: number, total: number) =>
  total === 0 ? "0%" : `${((done / total) * 100).toFixed(1)}%`;

/** the stored ticks, kept to the ids still in the list. a missing key,
 *  malformed json or a non-array is nothing to restore: null. */
export function restored(
  raw: string | null,
  ids: ReadonlySet<string>
): Set<string> | null {
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const kept = parsed.filter(
    (v): v is string => typeof v === "string" && ids.has(v)
  );
  return kept.length > 0 ? new Set(kept) : null;
}

/** full literal class strings, never composed: tailwind v4 is a jit over
 *  source text. a neutral (gray), warning or success tone, with the notice
 *  card's fill and ink. */
const tones: Record<Tone, { icon: LucideIcon; vars: string }> = {
  neutral: {
    icon: Info,
    vars: "[--tone-fill:var(--gray-3)] [--tone-ink:var(--gray-11)]",
  },
  warning: {
    icon: TriangleAlert,
    vars: "[--tone-fill:var(--warning-subtle)] [--tone-ink:var(--warning-11)]",
  },
  success: {
    icon: CircleCheck,
    vars: "[--tone-fill:var(--success-subtle)] [--tone-ink:var(--success-11)]",
  },
};

// every tab stop, and a linked row or section, scrolls to just below the
// pinned header and the status card: the header's height, the card's
// (--ds-checklist-status-h, which the root measures and writes itself; before
// the first measure, --_status-est, an estimate of its tallest state) and a
// 16px gap, less the room the page already keeps for AppShell's phone bar
// (--ds-scroll-pad). the stops take it from the root.
const clear_of_card =
  "[--_clear:calc(var(--ds-header-h,var(--ds-bar-h,0px))_+_var(--ds-checklist-status-h,var(--_status-est))_+_--spacing(4)_-_var(--ds-scroll-pad,0px))] [&_:is(a,button,input)]:scroll-mbs-(--_clear)";
const linked = "scroll-mbs-(--_clear)";

// a space that adds no width: the word break for text and accessible name,
// while the badge's own 8px margin is the whole visible gap, in any font
const Space = () => <span className="text-[0px]"> </span>;

// the fill's shadow is a smudge at 0 wide, and the fill turns success only
// with every item ticked
const fill_class = {
  empty: "bg-primary",
  part: "bg-primary shadow-track-fill",
  met: "bg-success shadow-track-fill",
};

type ViewProps = {
  sections: readonly ChecklistSection[];
  /** the ticked ids. */
  checked: ReadonlySet<string>;
  /** the confirm line in place of the controls row. */
  confirming: boolean;
  on_toggle: (id: string) => void;
  on_print: () => void;
  /** Reset all: open the confirm line. */
  on_ask_reset: () => void;
  /** Clear all ticks. */
  on_reset: () => void;
  /** Keep my ticks. */
  on_keep: () => void;
  words?: WordsOverride;
  /** each item row's `id` is the item's own id and each section's is the
   *  section's own, so `#<id>` links land; the app keeps them unique on the
   *  page. off: ids carry a per-instance prefix, safe for two lists. */
  link_ids?: boolean;
  /** appended last, on the root. */
  classes?: string;
};

/** the checklist drawn from its state: the legend, the status card (count,
 *  tally, bar, verdict), the controls or the confirm line, and a card per
 *  section. `Checklist` holds the state; this is it without storage. */
export function ChecklistView({
  sections,
  checked,
  confirming,
  on_toggle,
  on_print,
  on_ask_reset,
  on_reset,
  on_keep,
  words: words_in,
  link_ids = false,
  classes = "",
}: ViewProps) {
  const words = merged(words_in);
  const uid = useId();
  const items = sections.flatMap((s) => s.items);
  const total = items.length;
  const flagged = items.filter((i) => i.flag);
  const flag_total = flagged.length;
  const done = items.filter((i) => checked.has(i.id)).length;
  const flags_done = flagged.filter((i) => checked.has(i.id)).length;
  const { tier, tone, missing } = verdict_for(
    done,
    flags_done,
    total,
    flag_total
  );
  const { icon: Icon, vars } = tones[tone];
  const state = done === 0 ? "empty" : done === total ? "met" : "part";

  // the control the swap removed hands focus to the one it brings: Keep my
  // ticks when the confirm line opens, Reset all when it closes. keyed on the
  // change, so a view that mounts confirming moves nothing
  const keep_ref = useRef<HTMLButtonElement>(null);
  const reset_ref = useRef<HTMLButtonElement>(null);
  const was_confirming = useRef(confirming);
  useEffect(() => {
    if (was_confirming.current === confirming) return;
    was_confirming.current = confirming;
    (confirming ? keep_ref : reset_ref).current?.focus();
  }, [confirming]);

  // the card's real height, for the scroll margins: long words, a
  // wrapped tally badge or text zoom make it taller than the estimate
  const root = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const [r, c] = [root.current, card.current];
    if (!r || !c) return;
    const measure = () =>
      r.style.setProperty("--ds-checklist-status-h", `${c.offsetHeight}px`);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(c);
    return () => {
      watch.disconnect();
      r.style.removeProperty("--ds-checklist-status-h");
    };
  }, []);

  return (
    <div
      ref={root}
      className={`flex flex-col gap-4 text-gray-12 [--_status-est:--spacing(56)] [print-color-adjust:exact] sm:gap-5 sm:[--_status-est:--spacing(48)] ${clear_of_card} ${classes}`}
    >
      {flag_total > 0 && (
        // inline, so on a phone the sentence runs on after the badge
        <p className="text-sm">
          <Badge variant="warning" classes="me-2">
            {words.flag}
          </Badge>
          <Space />
          <span className="text-gray-11">{words.legend}</span>
        </p>
      )}

      <Card
        ref={card}
        aria-label={words.score}
        classes="sticky inset-bs-[var(--ds-header-h,var(--ds-bar-h,0px))] z-subbar print:static"
      >
        <CardBody>
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-2">
            {/* the space between the figure and "of" is text, so the count
                reads "9 of 28 checked" and not "9of 28" */}
            <p role="status" aria-live="polite" className="text-base">
              <b className="font-display text-3xl font-bold tabular-nums">
                {done}
              </b>{" "}
              <span className="text-gray-11">{words.count(total)}</span>
            </p>
            {flag_total > 0 && (
              <Badge variant={tone} data-part="tally">
                {tier === "empty"
                  ? words.to_check(flag_total)
                  : tier === "gaps"
                    ? words.unchecked(missing)
                    : words.clear}
              </Badge>
            )}
          </div>
          <div
            aria-hidden="true"
            data-part="bar"
            data-state={state === "part" ? undefined : state}
            className="mbs-3 block-2 rounded-full bg-panel inset-shadow-track forced-colors:outline forced-colors:outline-[CanvasText]"
          >
            <div
              className={`block-full rounded-full motion-safe:transition-[width] motion-safe:duration-slow motion-safe:ease-linear forced-colors:forced-color-adjust-none forced-colors:bg-[CanvasText] ${fill_class[state]}`}
              style={{ width: bar_width(done, total) }}
            />
          </div>
        </CardBody>
        {/* its text is the tier's alone, so a tick within a tier says nothing.
            forced colors drop its fill, so a line marks where it starts there */}
        <div
          role="status"
          aria-live="polite"
          data-tone={tone}
          className={`flex items-start bg-(--tone-fill) px-4 py-4 sm:px-6 forced-colors:border-bs forced-colors:border-[CanvasText] ${vars}`}
        >
          {/* one headline line tall, so the glyph centers on its first line. it
              takes no width: the lines under that one start at its edge */}
          <span className="-me-5 flex block-6 inline-5 shrink-0 items-center-safe text-(--tone-ink)">
            <Icon size={20} aria-hidden="true" />
          </span>
          <div>
            <p className="indent-8 font-display text-base font-bold *:indent-0">
              {words.verdict[tier].headline}
            </p>
            {words.verdict[tier].sub && (
              <p className="text-sm text-gray-11">{words.verdict[tier].sub}</p>
            )}
          </div>
        </div>
      </Card>

      {confirming ? (
        // biome-ignore lint/a11y/useSemanticElements: a fieldset groups form fields, not a question and its two answers
        <div
          role="group"
          aria-label={words.confirm_label}
          className="flex flex-wrap items-center-safe gap-3 print:hidden"
        >
          <p className="text-sm font-semibold">{words.confirm(done)}</p>
          <Button variant="secondary" ref={keep_ref} onClick={on_keep}>
            {words.keep}
          </Button>
          <Button variant="destructive" onClick={on_reset}>
            {words.clear_all}
          </Button>
        </div>
      ) : (
        <div
          data-part="controls"
          className="flex flex-wrap gap-3 max-sm:flex-col max-sm:gap-2 print:hidden"
        >
          <Button variant="secondary" onClick={on_print}>
            <Printer aria-hidden="true" />
            {words.print}
          </Button>
          <Button
            variant="ghost"
            ref={reset_ref}
            aria-disabled={done === 0 ? true : undefined}
            onClick={on_ask_reset}
          >
            <RotateCcw aria-hidden="true" />
            {words.reset}
          </Button>
        </div>
      )}

      {sections.map((section) => {
        const title_id = `${uid}-${section.id}`;
        return (
          <Card
            key={section.id}
            id={link_ids ? section.id : undefined}
            aria-labelledby={title_id}
            classes={link_ids ? linked : ""}
          >
            {/* the items bring the room under the head: the list's 8px and the
                first item's 12 */}
            <CardHeader classes="text-lg pbe-0!">
              <h2 id={title_id}>{section.title}</h2>
              {section.sub && (
                <p className="mbs-1 max-inline-160 text-sm text-gray-11">
                  {section.sub}
                </p>
              )}
            </CardHeader>
            <ul className="px-4 py-2 sm:px-6">
              {section.items.map((item) => {
                const box_id = `${uid}-${item.id}`;
                return (
                  <li
                    key={item.id}
                    id={link_ids ? item.id : undefined}
                    className={`grid grid-cols-[minmax(0,1fr)] break-inside-avoid ${link_ids ? linked : ""}`}
                  >
                    <input
                      type="checkbox"
                      id={box_id}
                      className="checkbox [grid-area:1/1] mbs-3.5"
                      checked={checked.has(item.id)}
                      onChange={() => on_toggle(item.id)}
                    />
                    {/* the label is the whole item, the box over its start, so
                        a press anywhere ticks it and two items touch. the badge
                        first, so it heads the first line when the text wraps
                        and is heard before the question */}
                    <label
                      htmlFor={box_id}
                      className="cursor-pointer py-3 ps-7 text-sm [grid-area:1/1]"
                    >
                      {item.flag && (
                        <>
                          <Badge variant="warning" classes="me-2">
                            {words.flag}
                          </Badge>
                          <Space />
                        </>
                      )}
                      {item.text}
                      {item.note && (
                        <>
                          {" "}
                          <span className="block mbs-1 text-xs text-gray-11">
                            {item.note}
                          </span>
                        </>
                      )}
                    </label>
                  </li>
                );
              })}
            </ul>
          </Card>
        );
      })}
    </div>
  );
}

type Props = {
  sections: readonly ChecklistSection[];
  /** the localStorage key the ticks persist under. change it, rather than
   *  renaming ids, when the list changes shape. */
  storage_key: string;
  words?: WordsOverride;
  /** see `ChecklistView`: item and section ids as given, for `#<id>` links. */
  link_ids?: boolean;
  /** appended last, on the root. */
  classes?: string;
};

/** a checklist whose ticks persist in localStorage: it renders empty, as the
 *  server does, and restores in an effect after the first paint. a storage
 *  that throws leaves it working for the session. */
export function Checklist({
  sections,
  storage_key,
  words,
  link_ids,
  classes,
}: Props) {
  const [checked, set_checked] = useState<ReadonlySet<string>>(() => new Set());
  const [confirming, set_confirming] = useState(false);
  // a string, so a parent that rebuilds the same list each render does not
  // restore again
  const id_list = sections.flatMap((s) => s.items.map((i) => i.id)).join("\n");
  const ids = useMemo(() => new Set(id_list.split("\n")), [id_list]);

  useEffect(() => {
    let raw: string | null;
    try {
      raw = localStorage.getItem(storage_key);
    } catch {
      return;
    }
    // a new key is another list: nothing of the last one carries over
    set_checked(restored(raw, ids) ?? new Set());
    set_confirming(false);
  }, [storage_key, ids]);

  const commit = (next: ReadonlySet<string>) => {
    set_checked(next);
    try {
      localStorage.setItem(storage_key, JSON.stringify([...next]));
    } catch {
      // private mode or a full quota: the ticks hold for the session
    }
  };

  return (
    <ChecklistView
      sections={sections}
      checked={checked}
      confirming={confirming}
      words={words}
      link_ids={link_ids}
      classes={classes}
      on_toggle={(id) => {
        const next = new Set(checked);
        if (!next.delete(id)) next.add(id);
        commit(next);
      }}
      on_print={() => window.print()}
      on_ask_reset={() => set_confirming(true)}
      on_reset={() => {
        commit(new Set());
        set_confirming(false);
      }}
      on_keep={() => set_confirming(false)}
    />
  );
}
