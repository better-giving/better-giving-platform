import {
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { JUMP_BAR_MIN_KINDS, STORY_SHORT_MAX } from "@/org-shape";
import { DonateButton } from "../donate";
import { DonorWords } from "../donor-words";
import type { TOrgItem } from "../items";
import { ItemsByCount } from "../items-by-count";
import { OrgMark } from "../org-mark";
import { OrgMeta } from "../org-meta";
import { OrgName } from "../org-name";
import { SECTION_HEADING } from "../section-heading";
import { SectionLink } from "../section-link";
import { LineStory, Story } from "../story";
import { OrgPageFrame } from "./org-page-frame";
import type { IOrgLayout } from "./types";
import { FailedLine } from "./ways-to-help";

type TKind = keyof IOrgLayout["failed"];

const KINDS: TKind[] = ["give", "programs", "videos"];

/** each kind's heading, which its jump-bar entry repeats. one Campaigns list
 * holds the supporter campaigns too */
const LABEL: Record<TKind, string> = {
  give: "Campaigns",
  programs: "Programs",
  videos: "Videos",
};

/** the in-page anchor each section takes */
const ANCHOR: Record<TKind, string> = {
  give: "campaigns",
  programs: "programs",
  videos: "videos",
};

const STORY_FIELD = "flex max-w-3xl flex-col gap-4 leading-relaxed md:text-lg";

/** 4+ items: a map of the page. identity and Donate first, the mark beside
 * them from md, the story cut to three lines (four on a phone) past
 * STORY_SHORT_MAX; then a
 * jump bar when there are 3 kinds of item (a kind whose read failed counts:
 * its section shows), a section per kind with the first 3 and "See all N",
 * and the donors' words */
export function Hub(props: IOrgLayout) {
  const { npo, failed, now, shape } = props;
  const [hero_donate, set_hero_donate] = useState<HTMLElement | null>(null);
  const [hero_name, set_hero_name] = useState<HTMLElement | null>(null);
  const tagline = npo.tagline?.trim();
  const lists: Record<TKind, TOrgItem[]> = {
    give: props.give,
    programs: props.programs,
    videos: props.videos,
  };
  // a failed kind keeps its section, so its line is seen
  const kinds = KINDS.filter((k) => failed[k] || lists[k].length > 0);

  return (
    <OrgPageFrame page={props} hero_donate={hero_donate} hero_name={hero_name}>
      <div className="page grid gap-4 pt-6 md:grid-cols-[auto_minmax(0,1fr)] md:gap-8 md:pt-10">
        <OrgMark name={npo.name} logo={npo.logo} size="lg" />
        <div className="flex min-w-0 flex-col gap-3">
          <OrgName ref={set_hero_name} name={npo.name} />
          {tagline && (
            <p className="text-lg text-gray-11 md:text-xl">{tagline}</p>
          )}
          <OrgMeta npo={npo} credential={props.credential} />
          <DonateButton
            ref={set_hero_donate}
            to={props.donate_to}
            size="lg"
            classes="mt-2 w-full md:w-70"
          />
          {shape.story_chars > 0 && (
            <div className="pt-2">
              {/* the rule frame cuts only a story past STORY_SHORT_MAX to
                  3 lines (4 on a phone) and an ellipsis; a shorter one shows
                  whole */}
              {shape.story_chars > STORY_SHORT_MAX ? (
                <LineStory
                  json={npo.overview_pt}
                  field={STORY_FIELD}
                  teaser="max-w-3xl leading-relaxed md:text-lg"
                />
              ) : (
                <Story json={npo.overview_pt} field={STORY_FIELD} />
              )}
            </div>
          )}
        </div>
      </div>
      {kinds.length >= JUMP_BAR_MIN_KINDS && (
        <JumpBar
          entries={kinds.map((k) => ({
            id: ANCHOR[k],
            label: LABEL[k],
            count: failed[k] ? null : lists[k].length,
          }))}
        />
      )}
      <div className="page flex flex-col gap-10 py-8 md:gap-12 md:py-10">
        {kinds.map((k) => (
          <KindSection key={k} id={ANCHOR[k]} heading={LABEL[k]}>
            <ItemsByCount items={lists[k]} now={now} />
            {failed[k] && <FailedLine kind={k} />}
          </KindSection>
        ))}
        <DonorWords
          messages={props.messages}
          on_more={props.on_more_messages}
          columns={3}
        />
      </div>
    </OrgPageFrame>
  );
}

interface IJumpEntry {
  id: string;
  label: string;
  /** null for a list that failed to load */
  count: number | null;
}

interface IJumpBar {
  entries: IJumpEntry[];
}

/** a link to each section with its count, on a rule across the page. the
 * section in view is dark with a 2px underline, the others neutral; the first
 * is current before any scroll. the row fits three kinds on a phone, and if
 * more ever overflow it scrolls with its scrollbar hidden */
function JumpBar({ entries }: IJumpBar) {
  const nav = useRef<HTMLElement>(null);
  const active = use_section_in_view(
    entries.map((e) => e.id),
    nav
  );
  return (
    // pinned under the page header, whose foot is 51px down on a phone and 59px
    // from sm (it sticks 1px above the top edge), so the current section is
    // always visible to read and no strip shows between them
    <nav
      ref={nav}
      aria-label="On this page"
      className="sticky top-[calc(--spacing(13)-1px)] z-subbar mt-8 border-b border-hairline bg-background sm:top-[calc(--spacing(15)-1px)] md:mt-10"
    >
      <div className="page">
        <ul className="flex gap-6 overflow-x-auto [scrollbar-width:none] md:gap-8 [&::-webkit-scrollbar]:hidden">
          {entries.map((e) => {
            const on = e.id === active;
            return (
              <li key={e.id} className="shrink-0">
                <SectionLink
                  id={e.id}
                  aria-current={on ? "location" : undefined}
                  classes={`flex min-h-11 items-center gap-1.5 border-b-2 font-semibold focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2 ${on ? "border-primary text-gray-12" : "border-transparent text-gray-11 hover:text-gray-12"}`}
                >
                  {e.label}
                  {e.count != null && (
                    <span className="font-medium">{e.count}</span>
                  )}
                </SectionLink>
              </li>
            );
          })}
        </ul>
      </div>
    </nav>
  );
}

/** a section counts as reached this far (px) before its top meets the bar's
 * foot: a jump lands it a little below the bar (`scroll-mt-28`), and it must
 * count as current there */
const LEAD = 24;

/** the last section whose top has reached the pinned jump bar's foot, so it is
 * the one being read; the first section before any scroll */
function use_section_in_view(
  ids: string[],
  bar: RefObject<HTMLElement | null>
): string | undefined {
  const [active, set_active] = useState<string | undefined>(ids[0]);
  const key = ids.join(",");
  useEffect(() => {
    const ids = key.split(",");
    const pick = () => {
      const foot = bar.current?.getBoundingClientRect().bottom ?? 0;
      let current = ids[0];
      for (const id of ids) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top <= foot + LEAD) current = id;
      }
      // the last section is short of the bar when the page ends under it
      const at_end =
        window.scrollY > 0 &&
        window.innerHeight + window.scrollY >=
          document.documentElement.scrollHeight - 2;
      if (at_end) current = ids[ids.length - 1];
      set_active(current);
    };
    pick();
    window.addEventListener("scroll", pick, { passive: true });
    window.addEventListener("resize", pick);
    return () => {
      window.removeEventListener("scroll", pick);
      window.removeEventListener("resize", pick);
    };
  }, [key, bar]);
  return active;
}

interface IKindSection {
  id: string;
  heading: string;
  children: ReactNode;
}

/** clears the pinned header and jump bar (about 105px) when an anchor lands
 * on it */
function KindSection({ id, heading, children }: IKindSection) {
  const heading_id = useId();
  return (
    <section
      id={id}
      aria-labelledby={heading_id}
      className="flex scroll-mt-28 flex-col gap-4"
    >
      <h2 id={heading_id} className={SECTION_HEADING}>
        {heading}
      </h2>
      {children}
    </section>
  );
}
