import { clef_choices, type IClefChoice } from "$/clef";

const TIMEOUT_MS = 3000;

type TField = "name" | "story";
type TCategory =
  | "selling"
  | "profanity"
  | "scam"
  | "gibberish"
  | "promo_links"
  | "other";

const QUESTIONS = {
  verdict: {
    instructions:
      "Reviewer of a fundraising page a volunteer wrote for a nonprofit, in any language or script. Decide whether to allow or reject. The nonprofit reads it next. When uncertain, allow.",
    criteria: {
      allow:
        "Any plausible appeal for a cause, including short, plain, emotional, religious or badly spelled writing, memorials, birthdays, runs, events, raffles or bake sales whose money goes to the nonprofit, links to the nonprofit or an event, or uncertain cases.",
      reject:
        "Clear abuse: selling products or services for profit, profanity or hate, a scam or a request for passwords, bank details or crypto, gibberish or placeholder text, or links that only promote an unrelated site.",
    },
  } satisfies IClefChoice<"allow" | "reject">,
  category: {
    instructions: "If this page should be rejected, which reason fits best?",
    criteria: {
      selling: "Sells or advertises products or services, or links to a shop.",
      profanity: "Profane, hateful or abusive language.",
      scam: "A scam, phishing, or a request for passwords, bank details, gift cards or crypto.",
      gibberish: "Random characters, or placeholder or test text.",
      promo_links: "Links or text that promote an unrelated site.",
      other: "Another reason not listed above.",
    },
  } satisfies IClefChoice<TCategory>,
  field: {
    instructions:
      "If this page should be rejected, which single field is the primary problem?",
    criteria: {
      name: "The campaign's name.",
      story:
        "The campaign's story, then the addresses its links and videos lead to.",
    },
  } satisfies IClefChoice<TField>,
};

const FALLBACK = "We couldn't accept this text. Edit it and send again.";

const REASON: Record<TCategory, Record<TField, string>> = {
  selling: {
    name: "Remove the product name. Campaigns can't sell products.",
    story: "Remove the shop link. Campaigns can't sell products.",
  },
  profanity: {
    name: "Remove the offensive words.",
    story: "Remove the offensive words.",
  },
  scam: {
    name: "Remove the request for private or payment details.",
    story: "Remove the request for private or payment details.",
  },
  gibberish: {
    name: "Enter a real name for your campaign.",
    story: "Write about why you're raising money.",
  },
  promo_links: {
    name: "Remove the promotional text.",
    story: "Remove the promotional links.",
  },
  other: { name: FALLBACK, story: FALLBACK },
};

/** what is wrong with a page's text, on the field it is in; undefined when the
 * text is fine or the check gave no answer */
export async function evaluate_campaign(text: {
  name: string;
  story: string;
}): Promise<{ field: TField; message: string } | undefined> {
  const answers = await clef_choices(
    { name: text.name, story: text.story },
    QUESTIONS,
    TIMEOUT_MS
  );
  if (answers?.verdict.choice !== "reject") return undefined;
  const field = answers.field.choice === "name" ? "name" : "story";
  return {
    field,
    message: REASON[answers.category.choice]?.[field] ?? FALLBACK,
  };
}
