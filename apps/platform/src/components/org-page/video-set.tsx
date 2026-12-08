import { Video } from "#/routes/_app.campaigns.$fund_id/video";
import type { IVideoItem } from "./items";

export interface IVideoSet {
  videos: IVideoItem[];
  /** how many there are in all when only some are shown, for the untitled
   * frames' "Video 1 of N" */
  total?: number;
}

/** one plays at full width, two as halves, three or four as one large over
 * the smaller ones, each with its title under it when it has one. phones
 * stack them all. nothing when there are none */
export function VideoSet({ videos, total }: IVideoSet) {
  const n = videos.length;
  if (n === 0) return null;
  const tiles = videos.map((v, i) => (
    <figure key={v.id} className="flex min-w-0 flex-col gap-2">
      {/* a frame's title is how assistive tech tells several apart */}
      <Video url={v.url} title={v.title ?? `Video ${i + 1} of ${total ?? n}`} />
      {v.title && <figcaption className="break-words">{v.title}</figcaption>}
    </figure>
  ));
  if (n < 3) {
    return (
      <div
        data-count={n}
        className={n === 2 ? "grid gap-4 md:grid-cols-2" : "grid gap-4"}
      >
        {tiles}
      </div>
    );
  }
  const [large, ...small] = tiles;
  return (
    <div data-count={n} className="grid gap-4">
      {large}
      <div
        className={`grid gap-4 ${small.length === 2 ? "md:grid-cols-2" : "md:grid-cols-3"}`}
      >
        {small}
      </div>
    </div>
  );
}
