import { GoalBar, Image } from "@better-giving/ui";
import { to_usd } from "@better-giving/ui/helpers";
import { Clock } from "lucide-react";
import { Link } from "react-router";
import { ends_label, type IGiveItem } from "./items";

export interface IGiveCard {
  item: IGiveItem;
  /** a lone item across the whole row: from md the image takes the card's
   * left side, the title steps up and its excerpt shows */
  feature?: boolean;
  /** epoch ms the end date counts down from: the loader's clock, so the
   * server render and hydration agree */
  now: number;
}

/** a card that is wholly a link: hover firms its step-6 edge to the step-8
 * interactive one, press nudges it like
 * `.btn-primary`. children react through the `card` group */
export const CARD_LINK =
  "group/card transition-colors hover:border-gray-8 active:translate-y-px";

/** the media frame both item cards share; a feature card sets its image
 * beside the text from md */
export function card_shell(feature: boolean): string {
  return `${CARD_LINK} relative grid h-full overflow-hidden bg-card rounded-card border border-hairline text-gray-12 has-[h3_a:focus-visible]:outline-2 has-[h3_a:focus-visible]:outline-ring has-[h3_a:focus-visible]:-outline-offset-2 grid-rows-[auto_1fr] ${feature ? "md:grid-cols-[2fr_3fr] md:grid-rows-1" : ""}`;
}

/** a campaign or supporter campaign. it names no kind: a supporter campaign
 * shows its byline ("by Jane", "with Acme") and nothing else sets it apart.
 * the title is the card's one link, stretched over it, so the link's name
 * stays the title. a goal's bar and figures sit on the card's bottom edge, so
 * neighbours in a row align with or without an end date; without a goal the
 * raised line follows the text, so no band is left where a bar would be */
export function GiveCard({ item, feature = false, now }: IGiveCard) {
  const ends = ends_label(item.ends_at, now);
  return (
    <article className={card_shell(feature)}>
      <ImageFrame src={item.image} feature={feature} />
      <div
        className={`flex min-w-0 flex-col gap-2 ${feature ? "p-4 md:p-6" : "p-4"}`}
      >
        <h3 className={`font-bold ${feature ? "md:text-xl" : ""}`}>
          <Link
            to={item.to}
            className="outline-0 after:absolute after:inset-0 after:content-['']"
          >
            {item.title}
          </Link>
        </h3>
        {item.byline && (
          <p className="truncate text-sm text-gray-11">{item.byline}</p>
        )}
        {feature && item.excerpt && (
          <p className="line-clamp-2 text-sm text-gray-11">{item.excerpt}</p>
        )}
        {ends && (
          <p className="flex items-start gap-1.5 text-sm text-gray-11">
            <span className="flex h-lh items-center">
              <Clock aria-hidden className="icon-sm" />
            </span>
            {ends}
          </p>
        )}
        <Progress title={item.title} raised={item.raised} goal={item.goal} />
      </div>
    </article>
  );
}

interface IImageFrame {
  src: string | null;
  /** from md, a side column the image fills, cropped to it */
  feature?: boolean;
}

/** the 4:1 slot, the image as uploaded filling it exactly, so nothing is
 * re-cropped; with no image the fill is the frame. its width is the caller's:
 * a grid cell stretches it to the column. a feature card's side column, from
 * md, is as tall as the text beside it and crops the image to fill it. zooms
 * on a `CARD_LINK` hover */
export function ImageFrame({ src, feature = false }: IImageFrame) {
  return (
    <div
      className={`aspect-4/1 overflow-hidden bg-gray-3 ${feature ? "md:aspect-auto md:h-full" : ""}`}
    >
      {src && (
        <Image
          src={src}
          alt=""
          className="size-full object-cover transition-[scale] duration-slow motion-safe:group-hover/card:scale-103"
        />
      )}
    </div>
  );
}

interface IProgress {
  title: string;
  raised: number;
  goal: number | null;
}

/** the bar and "$raised of $goal goal" with a goal, pushed to the bottom of a
 * card's flex column so neighbours in a row align; "$raised raised" without
 * one, following the text. the amount raised leads by a size and an ink step.
 * nothing raised yet still reads "$0 of $goal goal" */
export function Progress({ title, raised, goal }: IProgress) {
  const amount = (
    <span className="text-base text-gray-12">{to_usd(raised)}</span>
  );
  if (goal == null) {
    return <p className="figures text-sm text-gray-11">{amount} raised</p>;
  }
  return (
    <div className="mt-auto flex flex-col gap-2 pt-1">
      <GoalBar raised={raised} goal={goal} label={`${title}: amount raised`} />
      <p className="figures text-sm text-gray-11">
        {amount} of {to_usd(goal)} goal
      </p>
    </div>
  );
}
