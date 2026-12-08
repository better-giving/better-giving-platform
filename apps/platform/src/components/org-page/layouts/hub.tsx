import { type ReactNode, useId, useState } from "react";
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
import { Story } from "../story";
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

/** 4+ items: a map of the page. identity and Donate first, the mark beside
 * them from md, the story cut to three lines past STORY_SHORT_MAX; then a jump bar when there are
 * 3 kinds of item (a kind whose read failed counts: its section shows), a
 * section per kind with the
 * first 3 and "See all N", and the donors' words */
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
              <Story
                json={npo.overview_pt}
                // the rule frame cuts only a story past STORY_SHORT_MAX; a
                // shorter one shows whole
                cut={shape.story_chars > STORY_SHORT_MAX ? "lines" : undefined}
                field="flex max-w-3xl flex-col gap-4 leading-relaxed md:text-lg"
              />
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

/** a link to each section with its count in the quieter ink, on a rule
 * across the page; a row wider than a phone scrolls sideways */
function JumpBar({ entries }: IJumpBar) {
  return (
    <nav
      aria-label="On this page"
      className="mt-8 border-b border-hairline md:mt-10"
    >
      <div className="page">
        {/* the first label's text, not its target, on the page's edge. the
            scroller's padding keeps a link's focus ring inside its clip */}
        <ul className="-ml-3.5 flex gap-2 overflow-x-auto px-1 py-1 md:gap-4">
          {entries.map((e) => (
            <li key={e.id} className="shrink-0">
              <SectionLink
                id={e.id}
                classes="link flex min-h-11 items-center gap-1.5 px-2.5 font-semibold"
              >
                {e.label}
                {e.count != null && (
                  <span className="font-normal text-gray-11">{e.count}</span>
                )}
              </SectionLink>
            </li>
          ))}
        </ul>
      </div>
    </nav>
  );
}

interface IKindSection {
  id: string;
  heading: string;
  children: ReactNode;
}

/** clears the sticky header when an anchor lands on it */
function KindSection({ id, heading, children }: IKindSection) {
  const heading_id = useId();
  return (
    <section
      id={id}
      aria-labelledby={heading_id}
      className="flex scroll-mt-20 flex-col gap-4"
    >
      <h2 id={heading_id} className={SECTION_HEADING}>
        {heading}
      </h2>
      {children}
    </section>
  );
}
