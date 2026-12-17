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

/** a short story or none, and 0-3 items: the banner across the top (with
 * none, a quiet band), then one column: the name, the tagline, the details
 * row, Donate, the story, whatever there is to give to in one row, then the
 * donors' words. no side column */
export function Cover(props: IOrgLayout) {
  const { npo } = props;
  // the hero's Donate, which the header waits on before showing its own
  const [hero_donate, set_hero_donate] = useState<HTMLElement | null>(null);
  const tagline = npo.tagline?.trim();
  const { story_chars } = props.shape;

  return (
    <OrgPageFrame page={props} hero_donate={hero_donate}>
      {npo.image ? (
        // 4:1 as uploaded on a phone; wider, its height stops at 300px and
        // the strip crops to the page's width, so Donate stays on the first
        // screen
        <OrgBanner src={npo.image} classes="max-h-75" />
      ) : (
        <div aria-hidden className="h-16 bg-band md:h-24" />
      )}
      <div className="page flex flex-col gap-10 pt-8 pb-10 md:gap-12 md:pt-10 md:pb-16">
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
          {story_chars > 0 && (
            <div className="pt-2">
              {/* the size rules give Cover a short story; Clef can give it
                  a long one, which is cut as Article cuts it */}
              <Story
                json={npo.overview_pt}
                cut={story_chars > STORY_CLAMP ? "box" : undefined}
                field="flex max-w-3xl flex-col gap-4 leading-relaxed md:text-lg"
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
          columns={3}
        />
      </div>
    </OrgPageFrame>
  );
}
