import { href } from "react-router";
import {
  array,
  check,
  getDotPath,
  is,
  literal,
  looseObject,
  nullish,
  optional,
  pipe,
  safeParse,
  string,
} from "valibot";
import type { TargetType } from "#/components/goal-selector";
import {
  type ISupporterPage,
  supporter_page,
  supporter_page_to_send,
} from "@/campaign/supporter";
import { to_document } from "@/helpers/portable-text";

/** the supporter's campaign form, with every field as its input holds it */
export interface FV {
  name: string;
  slug: string;
  /** portable text json */
  story: { value: string; length?: number };
  videos: { url: string }[];
  /** a stored image's url, or what the uploader says of the file in it */
  banner: string;
  goal: { type: TargetType; value: string };
  /** yyyy-mm-dd, empty for none */
  ends_at: string;
  increments: { value: string; label: string }[];
}

/** what a form posts; the server reads `page` with `check_page` */
export interface IPageInput extends Omit<
  ISupporterPage,
  "story_text" | "increments"
> {
  increments: FV["increments"];
}

/** message by form path, e.g. `goal.value` */
export type TFieldErrors = Record<string, string>;

export type TIntent = "save" | "send" | "move";

/** what the server answers when it keeps the person on the form */
export interface IRefusal {
  errors: TFieldErrors;
  /** the nonprofit no longer takes new supporter campaigns */
  closed?: boolean;
  /** the person has sent as many requests as a day allows */
  limited?: boolean;
  /** the draft that keeps the page of a first request that wasn't sent */
  draft_id?: string;
  /** nothing on the form is wrong: the request itself failed */
  failed?: boolean;
}

/** what the photo's field says of a file or an address it can't take */
export const PHOTO_FAILURE: Record<string, string> = {
  "invalid-type": "invalid file type",
  "exceeds-size": "exceeds file size limit",
  failure: "failed to upload",
};

/** what a field says of text that can't be taken as it is, with no reason to
 * give */
export const TEXT_REFUSED =
  "We couldn't accept this text. Edit it and send again.";

export const BLANK: FV = {
  name: "",
  slug: "",
  story: { value: "" },
  videos: [],
  banner: "",
  goal: { type: "smart", value: "" },
  ends_at: "",
  increments: [],
};

export function to_form(page: ISupporterPage): FV {
  return {
    name: page.name,
    slug: page.slug,
    story: { value: page.story },
    videos: page.videos.map((url) => ({ url })),
    banner: page.banner ?? "",
    goal: page.target_smart
      ? { type: "smart", value: "" }
      : page.target_number === null
        ? { type: "none", value: "" }
        : { type: "fixed", value: String(page.target_number) },
    ends_at: page.ends_at?.slice(0, 10) ?? "",
    increments: page.increments.map(({ value, label }) => ({ value, label })),
  };
}

/** the page in the form. an own goal left blank is no goal yet in a draft, and
 * an amount still to enter in a page to send */
export function to_page(values: FV, send: boolean): IPageInput {
  const { goal } = values;
  const amount = goal.value?.trim() ?? "";
  const own_goal = goal.type === "fixed" && (send || amount !== "");
  return {
    name: values.name,
    slug: values.slug,
    story: values.story.value,
    videos: values.videos.map((x) => x.url),
    banner: values.banner || null,
    target_number: own_goal ? Number(amount) || 0 : null,
    target_smart: goal.type === "smart" ? true : null,
    ends_at: values.ends_at ? `${values.ends_at}T23:59:59.999Z` : null,
    increments: values.increments.map(({ value, label }) => ({ value, label })),
  };
}

/** where the form shows an issue with a field of the page */
function form_path(path: string): string {
  if (path === "target_number") return "goal.value";
  return path.startsWith("videos.") ? "videos" : path;
}

const story_key = optional(string());

/** a paragraph the nonprofit's review and the campaign's page read alike, as
 * every one the editor writes is. the review reads a story with `to_text` and
 * `story_links`: they pass over a paragraph with one malformed part, words
 * inside another paragraph and all but one of the links on the same words,
 * where the page draws what it can of each */
const story_block = pipe(
  looseObject({
    _key: story_key,
    children: array(
      looseObject({
        _type: literal("span"),
        _key: story_key,
        text: string(),
        marks: optional(array(string()), []),
      })
    ),
    markDefs: nullish(
      array(looseObject({ _type: string(), _key: string() })),
      []
    ),
  }),
  check(({ children, markDefs }) => {
    const keys = new Set(markDefs.map((x) => x._key));
    return (
      keys.size === markDefs.length &&
      children.every((x) => x.marks.filter((m) => keys.has(m)).length <= 1)
    );
  })
);

/** a story that isn't a document has no paragraphs to either reader. it is
 * stored trimmed, which can make it one */
const story_reads_alike = (story: unknown) =>
  typeof story !== "string" ||
  to_document(story.trim()).every((x) => is(story_block, x));

const AMOUNT = /^increments\.\d+\.value$/;

/** the page to store, or a message for each field that can't be stored. a page
 * no form would post has neither */
export function check_page(
  input: unknown,
  send: boolean
): { page: ISupporterPage } | { errors: TFieldErrors } | undefined {
  const story = (input as { story?: unknown } | undefined)?.story;
  if (!story_reads_alike(story)) return { errors: { story: TEXT_REFUSED } };
  const read = safeParse(send ? supporter_page_to_send : supporter_page, input);
  if (read.success) return { page: read.output };
  const errors: TFieldErrors = {};
  for (const issue of read.issues) {
    const path = getDotPath(issue);
    if (!path) return undefined;
    errors[form_path(path)] ??= AMOUNT.test(path)
      ? "Enter an amount above $0."
      : issue.message;
  }
  return { errors };
}

/** in `?draft=`, a new draft that can't be saved yet, such as one with no name:
 * its text waits in the browser while its nonprofit is changed */
export const UNSAVED = "new";

/** the chooser, picking another nonprofit for a draft */
export const change_npo_href = (draft: string) =>
  `${href("/campaigns/new")}?draft=${draft}`;

export const edit_href = (id: string) =>
  href("/dashboard/funds/:id/edit", { id });
