import { parse } from "valibot";
import { describe, expect, it } from "vitest";
import { supporter_page } from "@/campaign/supporter";
import {
  change_rows,
  ended_title,
  sentence_changes,
  status_badges,
  word_marks,
} from "./page";

/** marked words in brackets, so a case reads as the page does */
const show = (marks: { text: string; changed: boolean }[]) =>
  marks.map((m) => (m.changed ? `[${m.text}]` : m.text)).join("");
const words = (from: string, to: string) => {
  const marks = word_marks(from, to);
  return [show(marks.from), show(marks.to)];
};

describe("word_marks", () => {
  it.each([
    ["nothing changed", "Hot meals", "Hot meals", "Hot meals", "Hot meals"],
    [
      "added words",
      "Hot meals",
      "Hot fresh meals",
      "Hot meals",
      "Hot [fresh] meals",
    ],
    [
      "removed words",
      "Hot fresh meals",
      "Hot meals",
      "Hot [fresh] meals",
      "Hot meals",
    ],
    [
      "replaced words",
      "for 200 families",
      "for 300 homes",
      "for [200 families]",
      "for [300 homes]",
    ],
    ["empty old text", "", "Hot meals", "", "[Hot meals]"],
    ["empty new text", "Hot meals", "", "[Hot meals]", ""],
    ["both empty", "", "", "", ""],
    ["a word moved", "a b c", "b c a", "[a] b c", "b c [a]"],
  ])("%s", (_, from, to, marked_from, marked_to) => {
    expect(words(from, to)).toEqual([marked_from, marked_to]);
  });

  it("keeps each side's own paragraphs", () => {
    expect(words("One day.\n\nTwo days.", "One day.\n\nThree days.")).toEqual([
      "One day.\n\n[Two] days.",
      "One day.\n\n[Three] days.",
    ]);
  });
});

describe("sentence_changes", () => {
  it("lists only the sentences that differ, neighbors together", () => {
    expect(
      sentence_changes(
        "We cook. It costs $4.50 a plate. Thank you.",
        "We cook. We deliver. Every Friday! Thank you."
      )
    ).toEqual({
      removed: ["It costs $4.50 a plate."],
      added: ["We deliver. Every Friday!"],
    });
  });

  it("splits changes at paragraphs", () => {
    expect(
      sentence_changes(
        "We cook.\n\nThank you.",
        "We bake.\n\nThank you.\n\nBye."
      )
    ).toEqual({ removed: ["We cook."], added: ["We bake.", "Bye."] });
  });

  it("keeps new sentences in different paragraphs apart", () => {
    expect(sentence_changes("", "One.\n\nTwo.")).toEqual({
      removed: [],
      added: ["One.", "Two."],
    });
  });
});

const story = (...paragraphs: string[]) =>
  JSON.stringify(
    paragraphs.map((text, i) => ({
      _type: "block",
      _key: `b${i}`,
      style: "normal",
      markDefs: [],
      children: [{ _type: "span", _key: `s${i}`, text, marks: [] }],
    }))
  );
const page = (over: object = {}) =>
  parse(supporter_page, {
    name: "Winter meals",
    slug: "winter-meals",
    story: story("We cook."),
    ...over,
  });
const rows = (from: object, to: object, whole_story = false) =>
  change_rows(page(from), page(to), { host_image: "host.png", whole_story });

describe("change_rows", () => {
  it("has no row for a field that is the same", () => {
    expect(rows({}, {})).toEqual([]);
  });

  it.each([
    ["Name", { name: "A" }, { name: "B" }, ["A"], ["B"]],
    ["Campaign link", { slug: "a" }, { slug: "b" }, ["a"], ["b"]],
    [
      "Videos",
      {},
      { videos: ["https://v.co/1", "https://v.co/2"] },
      ["None"],
      ["https://v.co/1", "https://v.co/2"],
    ],
    [
      "Goal",
      { target_number: 3000 },
      { target_number: 4500.5 },
      ["$3,000"],
      ["$4,500.50"],
    ],
    ["Goal", { target_smart: true }, {}, ["Smart milestones"], ["None"]],
    [
      "End date",
      { ends_at: "2027-01-31T00:00:00.000Z" },
      {},
      ["Jan 31, 2027"],
      ["None"],
    ],
    [
      "Suggested amounts",
      {},
      {
        increments: [
          { value: "25", label: "Feeds one" },
          { value: "50", label: "" },
        ],
      },
      ["None"],
      ["$25 Feeds one", "$50"],
    ],
  ])("%s", (label, from, to, was, now) => {
    expect(rows(from, to)).toEqual([
      { label, from: { lines: was }, to: { lines: now } },
    ]);
  });

  it("shows photos, with the nonprofit's own where the page has none", () => {
    expect(rows({}, { banner: "https://i.co/new.png" })).toEqual([
      {
        label: "Photo",
        from: { photo: "host.png" },
        to: { photo: "https://i.co/new.png" },
      },
    ]);
  });

  it("lists a story's changed sentences only", () => {
    expect(rows({}, { story: story("We cook. We deliver.") })).toEqual([
      {
        label: "Story",
        from: { lines: [], empty: "Not on the live page" },
        to: { lines: ["We deliver."] },
      },
    ]);
    expect(rows({ story: story("We cook. We deliver.") }, {})).toEqual([
      {
        label: "Story",
        from: { lines: ["We deliver."] },
        to: { lines: [], empty: "Removed" },
      },
    ]);
  });

  it("says when only the look of the story changed", () => {
    const bold = story("We cook.").replace('"marks":[]', '"marks":["strong"]');
    const row = {
      label: "Story",
      from: { lines: [], empty: "Same words" },
      to: { lines: [], empty: "Formatting changed" },
    };
    expect(rows({}, { story: bold })).toEqual([row]);
    expect(rows({}, { story: bold }, true)).toEqual([row]);
  });

  it("can hold the whole story", () => {
    expect(rows({}, { story: story("We cook.", "Bye.") }, true)).toEqual([
      {
        label: "Story",
        from: { lines: ["We cook."] },
        to: { lines: ["We cook.", "Bye."] },
      },
    ]);
  });

  it("lists several fields in the form's order, the story last", () => {
    const labels = rows(
      {},
      { target_smart: true, name: "B", story: story("Bye.") }
    ).map((r) => r.label);
    expect(labels).toEqual(["Name", "Goal", "Story"]);
  });
});

describe("status_badges", () => {
  it.each([
    ["draft", ["Draft"]],
    ["waiting", ["Waiting for approval"]],
    ["declined", ["Declined"]],
    ["live", ["Live"]],
    ["changes_waiting", ["Live", "Changes waiting"]],
    ["ended", ["Ended"]],
  ] as const)("%s", (status, labels) => {
    expect(status_badges(status).map((b) => b.label)).toEqual(labels);
  });
});

describe("ended_title", () => {
  const at = "2026-12-21T10:00:00.000Z";
  it.each([
    ["npo", "Riverside Food Bank ended this campaign on Dec 21, 2026"],
    ["supporter", "You ended this campaign on Dec 21, 2026"],
    ["date", "This campaign ended on Dec 21, 2026"],
  ] as const)("by %s", (by, title) => {
    expect(ended_title({ by, at }, "Riverside Food Bank")).toBe(title);
  });
});
