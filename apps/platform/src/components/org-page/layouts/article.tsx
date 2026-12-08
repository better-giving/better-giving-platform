import { useState } from "react";
import { STORY_CLAMP } from "@/org-shape";
import { DonateButton } from "../donate";
import { DonorWords } from "../donor-words";
import { OrgBanner } from "../org-banner";
import { OrgMark } from "../org-mark";
import { OrgMeta } from "../org-meta";
import { OrgName } from "../org-name";
import { Story } from "../story";
import { OrgPageFrame } from "./org-page-frame";
import type { IOrgLayout } from "./types";
import { WaysToHelp } from "./ways-to-help";

/** the story's first block is the lead, a size up, when it is a paragraph: a
 * heading or a list keeps its own setting */
const LEAD = "[&>p:first-child]:text-xl md:[&>p:first-child]:text-2xl";

/** a long story, and 0-3 items: one reading column, centered. in order: the
 * mark, the name, the tagline and the details row, Donate, the banner when
 * there is one, the story with its lead (cut past STORY_CLAMP), whatever
 * there is to give to, then the donors' words. a phone reads the same order */
export function Article(props: IOrgLayout) {
  const { npo } = props;
  const [hero_donate, set_hero_donate] = useState<HTMLElement | null>(null);
  const [hero_name, set_hero_name] = useState<HTMLElement | null>(null);
  const tagline = npo.tagline?.trim();

  return (
    <OrgPageFrame page={props} hero_donate={hero_donate} hero_name={hero_name}>
      <div className="page pt-6 pb-10 md:pt-8 md:pb-16">
        <div className="mx-auto flex max-w-180 flex-col gap-10 md:gap-14">
          <div className="flex flex-col gap-4">
            <OrgMark name={npo.name} logo={npo.logo} size="md" />
            <OrgName ref={set_hero_name} name={npo.name} />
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
              <div className="pt-4 md:pt-6">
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
            stack
          />
          <DonorWords
            messages={props.messages}
            on_more={props.on_more_messages}
            columns={1}
          />
        </div>
      </div>
    </OrgPageFrame>
  );
}
