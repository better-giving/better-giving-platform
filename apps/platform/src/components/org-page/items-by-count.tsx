import { type TransitionEvent, useEffect, useRef, useState } from "react";
import { GiveCard } from "./give-card";
import type { IGiveItem, IProgramItem, IVideoItem, TOrgItem } from "./items";
import { ProgramCard } from "./program-card";
import { REVEAL_IN, reveal_delay } from "./reveal";
import { VideoSet } from "./video-set";

export interface IItemsByCount {
  items: TOrgItem[];
  /** epoch ms, see `GiveCard` */
  now: number;
  /** one card per row at every width, for a column too narrow for halves or
   * thirds; a lone card is still the feature card */
  stack?: boolean;
}

/** how many of a kind show before "See all N" */
const FIRST = 3;

/** a list laid out by its own count, never leaving an empty slot: 1 is a
 * feature card, 2 halves, 3 thirds, 4+ the first 3 and "See all N". campaigns
 * (supporter campaigns among them) and programs each take that rule by their
 * own count, and videos follow their own, so a mixed list renders campaigns,
 * then programs, then videos. on a phone every count is a single stack.
 * nothing for no items */
export function ItemsByCount({ items, now, stack }: IItemsByCount) {
  if (items.length === 0) return null;
  const give = items.filter(
    (x): x is IGiveItem => x.kind === "campaign" || x.kind === "supporter"
  );
  const programs = items.filter((x): x is IProgramItem => x.kind === "program");
  const videos = items.filter((x): x is IVideoItem => x.kind === "video");
  return (
    <div className="flex flex-col gap-4">
      {give.length > 0 && <ByCount items={give} now={now} stack={stack} />}
      {programs.length > 0 && (
        <ByCount items={programs} now={now} stack={stack} />
      )}
      <VideoReveal videos={videos} />
    </div>
  );
}

interface IVideoReveal {
  videos: IVideoItem[];
}

/** videos take the same rule as cards: the first 3 and "See all N". the rest
 * are not rendered until asked for, since each is a player */
function VideoReveal({ videos }: IVideoReveal) {
  const [open, set_open] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const more = videos.length > FIRST && !open;

  // the button goes when pressed: focus moves to the first video it brought in
  useEffect(() => {
    if (!open) return;
    wrap.current?.querySelectorAll("iframe")[FIRST]?.focus();
  }, [open]);

  return (
    <>
      <div ref={wrap} className="contents">
        <VideoSet
          videos={more ? videos.slice(0, FIRST) : videos}
          total={videos.length}
        />
      </div>
      {more && (
        <button
          type="button"
          onClick={() => set_open(true)}
          aria-label={`See all ${videos.length} videos`}
          className="btn btn-secondary self-center"
        >
          See all {videos.length}
        </button>
      )}
    </>
  );
}

type TCardItem = IGiveItem | IProgramItem;

interface IByCount {
  items: TCardItem[];
  now: number;
  stack?: boolean;
}

function ByCount({ items, now, stack }: IByCount) {
  const n = items.length;
  if (n > FIRST) {
    const noun = items[0]?.kind === "program" ? "programs" : "campaigns";
    return <RevealGrid items={items} now={now} noun={noun} stack={stack} />;
  }
  return (
    <ul data-count={n} className={`grid gap-4 ${stack ? "" : count_grid(n)}`}>
      {items.map((x) => (
        <li key={x.id}>
          {/* a lone card is the feature card, unless the column is too narrow
              for image beside text */}
          <ItemCard item={x} now={now} feature={n === 1 && !stack} />
        </li>
      ))}
    </ul>
  );
}

interface IItemCard {
  item: TCardItem;
  now: number;
  feature?: boolean;
}

function ItemCard({ item, now, feature }: IItemCard) {
  return item.kind === "program" ? (
    <ProgramCard item={item} feature={feature} />
  ) : (
    <GiveCard item={item} now={now} feature={feature} />
  );
}

/** a lone card across the row, 2 halves, 3 or more thirds, all from md */
function count_grid(n: number): string {
  return n === 1 ? "" : n === 2 ? "md:grid-cols-2" : "md:grid-cols-3";
}

interface IRevealGrid {
  items: TCardItem[];
  now: number;
  /** what the list holds, so two "See all" buttons in one section are told apart */
  noun: string;
  /** one card per row, as `ItemsByCount`'s `stack` */
  stack?: boolean;
}

/** the first 3 in thirds and "See all N" under them. the rest are in the dom
 * from the start, hidden by css alone, so the server render needs no
 * viewport. the reveal is one way: its button goes, and focus moves to the
 * first item it brought in. the rise plays once, so the entrance classes go
 * once the last item has settled */
function RevealGrid({ items, now, noun, stack }: IRevealGrid) {
  const [open, set_open] = useState(false);
  const [rising, set_rising] = useState(false);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (!open) return;
    list.current?.children[FIRST]?.querySelector("a")?.focus();
  }, [open]);

  function held(i: number): string {
    if (i < FIRST) return "";
    if (!open) return "hidden";
    return rising ? REVEAL_IN : "";
  }
  const delay = (i: number) =>
    open && rising && i >= FIRST ? reveal_delay(i - FIRST) : undefined;
  // the last item has the longest delay, so it settles last
  function settle(e: TransitionEvent<HTMLUListElement>) {
    if (e.target === e.currentTarget.lastElementChild) set_rising(false);
  }

  return (
    <div className="flex flex-col gap-4">
      <ul
        ref={list}
        data-count={items.length}
        className={`grid gap-4 ${stack ? "" : "md:grid-cols-3"}`}
        onTransitionEnd={settle}
        onTransitionCancel={settle}
      >
        {items.map((x, i) => (
          <li key={x.id} className={held(i)} style={delay(i)}>
            <ItemCard item={x} now={now} />
          </li>
        ))}
      </ul>
      {!open && (
        <button
          type="button"
          onClick={() => {
            set_rising(true);
            set_open(true);
          }}
          aria-label={`See all ${items.length} ${noun}`}
          className="btn btn-secondary self-center"
        >
          See all {items.length}
        </button>
      )}
    </div>
  );
}
