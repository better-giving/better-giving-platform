import { Link } from "react-router";
import { card_shell, ImageFrame, Progress } from "./give-card";
import type { IProgramItem } from "./items";

export interface IProgramCard {
  item: IProgramItem;
  /** a lone item across the whole row: from md the image takes the card's
   * left side and the title steps up */
  feature?: boolean;
}

/** a program, laid out as a campaign's card: the 4:1 image across the top,
 * the text column the card's full width, a goal's bar and figures on the
 * card's bottom edge. the title is the card's one link, stretched over it */
export function ProgramCard({ item, feature = false }: IProgramCard) {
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
        {item.summary && (
          <p className="line-clamp-2 text-sm text-gray-11">{item.summary}</p>
        )}
        {item.goal != null && (
          <Progress title={item.title} raised={item.raised} goal={item.goal} />
        )}
      </div>
    </article>
  );
}
