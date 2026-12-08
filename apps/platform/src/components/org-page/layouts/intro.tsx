import { useState } from "react";
import { DonateButton } from "../donate";
import { DonorWords } from "../donor-words";
import { OrgMark } from "../org-mark";
import { OrgMeta } from "../org-meta";
import { OrgName } from "../org-name";
import { OrgPageFrame } from "./org-page-frame";
import type { IOrgLayout } from "./types";
import { WaysToHelp } from "./ways-to-help";

/** no story and nothing to list: one card with the mark, the name, the
 * tagline, the details row and Donate across it. from md it is centred on
 * the band, which fills main down to the footer. a list that failed to load
 * (so counted as nothing to list) keeps its line under the card, and donors'
 * words, when there are some, follow */
export function Intro(props: IOrgLayout) {
  const { npo } = props;
  // the card's Donate, which the header waits on before showing its own
  const [hero_donate, set_hero_donate] = useState<HTMLElement | null>(null);
  // the hero's name, which the header's mark and name wait on
  const [hero_name, set_hero_name] = useState<HTMLElement | null>(null);
  const tagline = npo.tagline?.trim();

  return (
    <OrgPageFrame page={props} hero_donate={hero_donate} hero_name={hero_name}>
      <div className="flex flex-1 flex-col md:bg-band">
        <div className="page flex flex-1 flex-col justify-center py-6 md:py-12">
          <div className="mx-auto flex w-full max-w-xl flex-col gap-8">
            <section
              aria-label={`Give to ${npo.name}`}
              className="card flex flex-col gap-5"
            >
              <OrgMark name={npo.name} logo={npo.logo} size="lg" />
              <OrgName ref={set_hero_name} name={npo.name} />
              {tagline && (
                <p className="text-lg text-gray-11 md:text-xl">{tagline}</p>
              )}
              <OrgMeta npo={npo} credential={props.credential} />
              <DonateButton
                ref={set_hero_donate}
                to={props.donate_to}
                size="lg"
                classes="w-full"
              />
            </section>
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
            />
          </div>
        </div>
      </div>
    </OrgPageFrame>
  );
}
