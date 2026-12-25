import { ExtLink, GoalBar, initials } from "@better-giving/ui";
import { to_usd } from "@better-giving/ui/helpers";
import { Fragment, type ReactNode } from "react";
import { extract_youtube_id } from "#/components/youtube-player";
import { Video } from "#/routes/_app.campaigns.$fund_id/video";

/** a rare, destructive action that stays quiet beside the others */
export const quiet_destructive =
  "cursor-pointer rounded py-1 text-sm font-semibold text-destructive-subtle-fg hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:text-gray-11 disabled:no-underline";

/** a nested page's `PageHeader` on a phone: the page above on its own line, as a
 * way back, then the name, then the status */
export const stacked_header =
  "max-sm:[&_ol>li]:basis-full max-sm:[&_ol>li>svg]:order-first max-sm:[&_ol>li>svg]:-scale-x-100 max-sm:rtl:[&_ol>li>svg]:scale-x-100 max-sm:[&_ol>li:last-child]:text-lg max-sm:[&_.lead-row]:flex-wrap max-sm:[&_.lead-row]:gap-y-1.5 max-sm:[&_.lead-row>:first-child]:basis-full max-sm:[&_.lead-1lh]:gap-4";

interface ITile {
  src: string | null;
  /** its initials show while there is no image */
  name: string;
  /** size, corner and initials size */
  classes: string;
  /** names the image where it is content; beside the campaign's visible name it
   * is decoration */
  alt?: string;
}

/** a campaign's picture */
export function Tile({ src, name, classes, alt = "" }: ITile) {
  return (
    <span
      aria-hidden={src && alt ? undefined : true}
      className={`relative grid shrink-0 place-items-center overflow-hidden bg-secondary font-bold text-accent-12 ${classes}`}
    >
      <span aria-hidden>{initials(name)}</span>
      {src && (
        <img
          src={src}
          alt={alt}
          className="absolute inset-0 size-full object-cover"
        />
      )}
    </span>
  );
}

export interface IRaised {
  raised: number;
  /** null draws the figure alone, without a bar */
  goal: number | null;
}

interface IRaisedProgress extends IRaised {
  /** the page's one figure, not a detail of a page shown on it */
  large?: boolean;
}

export function Raised({ raised, goal, large }: IRaisedProgress) {
  return (
    <div className="grid gap-3">
      <p className="text-sm text-gray-11">
        <span
          className={`font-bold text-gray-12 tabular-nums ${large ? "text-2xl sm:text-3xl" : "text-xl"}`}
        >
          {to_usd(raised)}
        </span>{" "}
        {goal === null ? "raised" : `raised of ${to_usd(goal)} goal`}
      </p>
      {goal !== null && <GoalBar raised={raised} goal={goal} />}
    </div>
  );
}

interface ICampaignVideos {
  /** the campaign's name, for a video without a title */
  name: string;
  videos: { url: string; title?: string }[];
  classes?: string;
}

/** a campaign page's videos: a player for each one on YouTube, a link to any
 * other */
export function CampaignVideos(props: ICampaignVideos) {
  if (props.videos.length === 0) return null;
  return (
    <section className={`flex flex-col gap-2 ${props.classes ?? ""}`}>
      {props.videos.map(({ url, title }) =>
        extract_youtube_id(url) ? (
          <Video
            key={url}
            url={url}
            title={`Play video: ${title || props.name}`}
          />
        ) : (
          <ExtLink key={url} href={url} className="link">
            {url}
          </ExtLink>
        )
      )}
    </section>
  );
}

export interface ILabeledRow {
  label: string;
  /** a row without a value is left out */
  value: ReactNode;
  /** the value sits under its label, at full width */
  stacked?: boolean;
}

interface ILabeledRows {
  rows: ILabeledRow[];
  classes?: string;
}

export function LabeledRows({ rows, classes = "" }: ILabeledRows) {
  const shown = rows.filter((r) => r.value);
  if (shown.length === 0) return null;
  return (
    <dl
      className={`grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-1.5 text-sm ${classes}`}
    >
      {shown.map((r) => (
        <div
          key={r.label}
          className={`col-span-full grid ${r.stacked ? "gap-1" : "grid-cols-subgrid items-baseline"}`}
        >
          <dt className="text-gray-11">{r.label}</dt>
          <dd className="min-w-0 wrap-anywhere">{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** an address that breaks after a slash or a hyphen before anywhere else */
export const Address = ({ address }: { address: string }) =>
  address.split(/(?<=[/-])/).map((part, i) => (
    <Fragment key={i}>
      {part}
      <wbr />
    </Fragment>
  ));
