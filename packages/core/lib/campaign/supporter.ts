import {
  array,
  check,
  gtValue,
  type InferOutput,
  isoTimestamp,
  lazy,
  literal,
  maxLength,
  nonEmpty,
  nullable,
  number,
  object,
  optional,
  pipe,
  startsWith,
  string,
  transform,
  trim,
  url,
} from "valibot";
import { story_length, to_text } from "../helpers/portable-text";
import { $, increment, MAX_NUM_INCREMENTS, segment_ref } from "../schemas";
import { CAMPAIGN_SLUG_MAX, STORY_MAX_CHARS } from "./types";

const https = pipe(
  $,
  url("Enter a valid https link."),
  startsWith("https://", "Enter a valid https link.")
);

const supporter_slug = pipe(
  $,
  nonEmpty("Enter a campaign link."),
  segment_ref,
  maxLength(CAMPAIGN_SLUG_MAX, `Use ${CAMPAIGN_SLUG_MAX} characters or fewer`)
);

const story = pipe(
  $,
  check(
    (x) => story_length(x) <= STORY_MAX_CHARS,
    "Keep your story under 8,000 characters."
  )
);

const entries = {
  name: pipe($, nonEmpty("Enter a name for your campaign.")),
  slug: optional(
    lazy((x) => (x ? supporter_slug : $)),
    ""
  ),
  /** portable text json */
  story: optional(story, ""),
  videos: optional(array(https), []),
  banner: optional(nullable(https), null),
  /** the goal, as `campaigns.target_*`: an amount, smart milestones, or neither */
  target_number: optional(
    nullable(pipe(number(), gtValue(0, "Enter an amount above $0."))),
    null
  ),
  target_smart: optional(nullable(literal(true)), null),
  ends_at: optional(nullable(pipe($, isoTimestamp())), null),
  increments: optional(
    pipe(array(increment), maxLength(MAX_NUM_INCREMENTS)),
    []
  ),
};

const one_goal = (x: {
  target_number: number | null;
  target_smart: true | null;
}) => x.target_number === null || x.target_smart === null;

const with_text = <T extends { story: string }>(x: T) => ({
  ...x,
  /** the story's plain text, always taken from `story` */
  story_text: to_text(x.story),
});

/** a supporter's page as it is saved and as it is read back: only the name is
 * required, and a field a stored page lacks reads as empty */
export const supporter_page = pipe(
  object(entries),
  check((x) => one_goal(x), "Choose one kind of goal."),
  transform((x) => with_text(x))
);

/** a page complete enough to send for approval */
export const supporter_page_to_send = pipe(
  object({
    ...entries,
    slug: supporter_slug,
    story: pipe(
      story,
      check((x) => to_text(x).trim() !== "", "Write your story.")
    ),
    ends_at: optional(
      nullable(
        pipe(
          $,
          isoTimestamp(),
          check(
            (x) => x.slice(0, 10) > new Date().toISOString().slice(0, 10),
            "Pick a date after today."
          )
        )
      ),
      null
    ),
  }),
  check((x) => one_goal(x), "Choose one kind of goal."),
  transform((x) => with_text(x))
);

export interface ISupporterPage extends InferOutput<typeof supporter_page> {}

export const SUPPORTER_MESSAGE_MAX = 500;

/** the nonprofit's optional message on a decline or an ending. only spaces is
 * no message; a form posts line breaks as crlf and its field counts them as one */
export const supporter_message = pipe(
  optional(nullable(string()), ""),
  transform((x) => (x ?? "").replace(/\r\n?/g, "\n")),
  string(),
  trim(),
  maxLength(
    SUPPORTER_MESSAGE_MAX,
    `Use ${SUPPORTER_MESSAGE_MAX} characters or fewer`
  ),
  transform((x) => x || null)
);

export type TSupporterPageField =
  | "name"
  | "slug"
  | "story"
  | "videos"
  | "banner"
  | "goal"
  | "ends_at"
  | "increments";

const instant = (iso: string | null) => (iso ? Date.parse(iso) : null);

/** the fields two versions differ in, in the form's order */
export function supporter_page_changes(
  from: ISupporterPage,
  to: ISupporterPage
): TSupporterPageField[] {
  const list = (xs: string[]) => JSON.stringify(xs);
  const amounts = (p: ISupporterPage) =>
    list(p.increments.flatMap((x) => [x.value, x.label]));
  const same: Record<TSupporterPageField, boolean> = {
    name: from.name === to.name,
    slug: from.slug.toLowerCase() === to.slug.toLowerCase(),
    story: from.story === to.story,
    videos: list(from.videos) === list(to.videos),
    banner: from.banner === to.banner,
    goal:
      from.target_number === to.target_number &&
      from.target_smart === to.target_smart,
    ends_at: instant(from.ends_at) === instant(to.ends_at),
    increments: amounts(from) === amounts(to),
  };
  return (Object.keys(same) as TSupporterPageField[]).filter((k) => !same[k]);
}

export type TSupporterCampaignState =
  | "draft"
  | "waiting"
  | "declined"
  | "approved";

/** what a supporter campaign shows as; `changes_waiting` is live too */
export type TSupporterCampaignStatus =
  | "draft"
  | "waiting"
  | "declined"
  | "live"
  | "changes_waiting"
  | "ended";

/** the nonprofit's answer the supporter has yet to act on */
export interface ISupporterAnswer {
  kind: "declined" | "changes_declined";
  message: string | null;
  at: string;
}
