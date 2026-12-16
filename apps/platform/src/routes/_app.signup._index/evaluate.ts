import { CLEF_MODEL, clef_choices, type IClefChoice } from "$/clef";

export const SPAM_MODEL = CLEF_MODEL;
export const SPAM_TIMEOUT_MS = 3000;

interface ISignupData {
  first_name: string;
  last_name: string;
  email: string;
}

interface IOrgData {
  o_name: string;
  email: string;
}

type TSpamCategory =
  | "fake_name"
  | "test_account"
  | "profanity"
  | "spam"
  | "bot"
  | "suspicious_email"
  | "other";

type TPersonField = "first_name" | "last_name" | "email";
type TOrgField = "o_name" | "email";

interface IBaseEvaluation<F extends string> {
  is_spam: boolean;
  /** probability of rejection (0–1), recorded for logging rather than re-thresholded */
  spam_score: number;
  category: TSpamCategory | null;
  /** rendered beneath the rejected field; empty when allowed */
  explanation: string;
  field: F | null;
}

export type IEvaluation = IBaseEvaluation<TPersonField>;
export type IOrgEvaluation = IBaseEvaluation<TOrgField>;

const REJECT_CRITERIA =
  "Clear spam or invalid submission: gibberish, placeholder or padded entries (test, asdf, xxx, long digit runs), profanity, a name used as ad space (links, emoji, prices, marketing copy), or a disposable or temporary email domain (such as mailinator, guerrillamail, tempmail, yopmail, 10minutemail).";

const CATEGORY_QUESTION: IClefChoice<TSpamCategory> = {
  instructions:
    "If this submission should be rejected, which spam category fits best?",
  criteria: {
    fake_name:
      "Gibberish, random keystrokes, padded characters, or long digit runs in a name.",
    test_account:
      "Placeholder or test submission such as test, asdf, xxx, or dummy data.",
    profanity: "Profane, vulgar, or abusive language.",
    spam: "Name used as ad space with links, emoji, prices, or marketing copy.",
    bot: "Automated or bot-generated synthetic submission.",
    suspicious_email: "Disposable, temporary, or throwaway email domain.",
    other: "Another invalid or spam reason not listed above.",
  },
};

/* the ban list and the allowance are kept about the same length on purpose: a
 * long list of what to refuse beside a short one of what to accept pulls every
 * borderline verdict toward reject, which is how a real applicant gets
 * turned away. */
const PERSON_QUESTIONS = {
  verdict: {
    instructions:
      "Nonprofit signup validator for a person's name and email in any language or script. Decide whether to allow or reject. When uncertain, allow.",
    criteria: {
      allow:
        "Plausible real person name and ordinary personal or work email, including names from any culture or script, single-word or very short names, unfamiliar spellings, hyphens, apostrophes, particles, honorifics, minor typos, or uncertain cases.",
      reject: REJECT_CRITERIA,
    },
  } satisfies IClefChoice<"allow" | "reject">,
  category: CATEGORY_QUESTION,
  field: {
    instructions:
      "If this signup submission should be rejected, which single field is the primary problem?",
    criteria: {
      first_name:
        "The first name is gibberish, placeholder, profanity, or ad copy.",
      last_name:
        "The last name is gibberish, placeholder, profanity, or ad copy.",
      email:
        "The email address uses a disposable, temporary, or invalid spam domain.",
    },
  } satisfies IClefChoice<TPersonField>,
};

const ORG_QUESTIONS = {
  verdict: {
    instructions:
      "Nonprofit lead validator for an organization name and work email in any language or script. The name is an organization, not a person. Decide whether to allow or reject. When uncertain, allow.",
    criteria: {
      allow:
        "Any plausible organization name (charity, foundation, trust, church, school, community group, acronym, initials, ordinary words used as a name, phrase-like name, non-English name, or numbers like 826 Valencia) with an ordinary email, or uncertain cases.",
      reject: REJECT_CRITERIA,
    },
  } satisfies IClefChoice<"allow" | "reject">,
  category: CATEGORY_QUESTION,
  field: {
    instructions:
      "If this organization lead should be rejected, which single field is the primary problem?",
    criteria: {
      o_name:
        "The organization name is gibberish, placeholder, profanity, or ad copy.",
      email:
        "The email address uses a disposable, temporary, or invalid spam domain.",
    },
  } satisfies IClefChoice<TOrgField>,
};

/** Clef 2 does not generate free-form text, so rejections map (field, category)
 * to short, deterministic messages shown beneath the offending field. */
function explain_rejection(
  field: TPersonField | TOrgField,
  category: TSpamCategory
): string {
  if (field === "email") {
    return category === "suspicious_email"
      ? "Use a personal or work email address."
      : "Enter a valid email address.";
  }

  const label =
    field === "first_name"
      ? "your first name"
      : field === "last_name"
        ? "your last name"
        : "the organization name";

  if (category === "profanity")
    return `Remove inappropriate language from ${label}.`;
  if (category === "spam")
    return `Remove links or promotional text from ${label}.`;

  if (field === "first_name") return "Enter your real first name.";
  if (field === "last_name") return "Enter your real last name.";
  return "Enter your organization's real name.";
}

function to_evaluation<F extends TPersonField | TOrgField>(answers: {
  verdict: {
    choice: "allow" | "reject";
    probabilities: Partial<Record<"allow" | "reject", number>>;
    confidence?: number;
  };
  category: { choice: TSpamCategory };
  field: { choice: F };
}): IBaseEvaluation<F> {
  if (answers.verdict.choice !== "reject") {
    return {
      is_spam: false,
      spam_score: answers.verdict.probabilities.reject ?? 0,
      category: null,
      explanation: "",
      field: null,
    };
  }

  const category = answers.category.choice;
  const field = answers.field.choice;
  return {
    is_spam: true,
    spam_score:
      answers.verdict.probabilities.reject ?? answers.verdict.confidence ?? 1,
    category,
    explanation: explain_rejection(field, category),
    field,
  };
}

export const evaluate = async (
  data: ISignupData
): Promise<IEvaluation | undefined> => {
  const answers = await clef_choices(
    {
      first_name: data.first_name,
      last_name: data.last_name,
      email: data.email,
    },
    PERSON_QUESTIONS,
    SPAM_TIMEOUT_MS
  );
  return answers ? to_evaluation(answers) : undefined;
};

/** the lead forms submit an organization, so they get a prompt that expects
 * one — an organization name handed to the person validator reads to it as a
 * fake name, and a real applicant is refused. */
export const evaluate_org = async (
  data: IOrgData
): Promise<IOrgEvaluation | undefined> => {
  const answers = await clef_choices(
    {
      organization: data.o_name,
      email: data.email,
    },
    ORG_QUESTIONS,
    SPAM_TIMEOUT_MS
  );
  return answers ? to_evaluation(answers) : undefined;
};
