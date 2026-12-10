import { useState } from "react";
import { STORY_CLAMP } from "@/org-shape";
import { DonateButton } from "../donate";
import { DonorWords } from "../donor-words";
import { OrgBanner } from "../org-banner";
import { OrgMeta } from "../org-meta";
import { OrgName } from "../org-name";
import { Story } from "../story";
import { OrgPageFrame } from "./org-page-frame";
import type { IOrgLayout } from "./types";
import { WaysToHelp } from "./ways-to-help";

/** the story's first block is the lead, a size up, when it is a paragraph: a
 * heading or a list keeps its own setting */
const LEAD = "[&>p:first-child]:text-xl md:[&>p:first-child]:text-2xl";

/** the story, donor words and details keep a reading measure (720px) */
const MEASURE = "max-w-180";

/** a long story, and 0-3 items: one column from the page's left edge, where
 * the header's logo starts. in order: the name, the tagline and the details
 * row, Donate, the banner when there is one, the story with its lead (cut
 * past STORY_CLAMP, at a reading measure), whatever there is to give to at the
 * content's width, then the donors' words. a phone reads the same order */
export function Article(props: IOrgLayout) {
  const { npo } = props;
  const [hero_donate, set_hero_donate] = useState<HTMLElement | null>(null);
  const tagline = npo.tagline?.trim();

  return (
    <OrgPageFrame page={props} hero_donate={hero_donate}>
      <div className="page pt-6 pb-10 md:pt-8 md:pb-16">
        <div className="flex flex-col gap-10 md:gap-14">
          <div className="flex flex-col gap-4">
            <OrgName name={npo.name} />
            {tagline && (
              <p className="text-lg text-gray-11 md:text-2xl">{tagline}</p>
            )}
            <OrgMeta npo={npo} credential={props.credential} />
            <DonateButton
              ref={set_hero_donate}
              to={props.donate_to}
              size="lg"
              classes="mt-2 w-full md:w-70"
            />
            {npo.image && (
              <figure className="pt-4">
                <OrgBanner src={npo.image} classes="rounded" />
              </figure>
            )}
            {props.shape.story_chars > 0 && (
              <div className={`pt-4 md:pt-6 ${MEASURE}`}>
                <Story
                  json={npo.overview_pt}
                  cut={
                    props.shape.story_chars > STORY_CLAMP ? "box" : undefined
                  }
                  field={`flex flex-col gap-5 leading-relaxed md:text-lg ${LEAD}`}
                />
              </div>
            )}
          </div>
          <WaysToHelp
            give={props.give}
            programs={props.programs}
            videos={props.videos}
            failed={props.failed}
            now={props.now}
          />
          <DonorWords
            messages={props.messages}
            on_more={props.on_more_messages}
            columns={1}
            classes={MEASURE}
          />
        </div>
      </div>
    </OrgPageFrame>
  );
}
