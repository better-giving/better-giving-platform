import { beforeEach, describe, expect, it, vi } from "vitest";

const clef_choices = vi.hoisted(() => vi.fn());
vi.mock("$/clef", () => ({
  CLEF_MODEL: "@cf/cloudflare/clef-2",
  clef_choices,
}));

import {
  evaluate,
  evaluate_org,
  SPAM_MODEL,
  SPAM_TIMEOUT_MS,
} from "./evaluate";

describe("signup spam evaluation", () => {
  beforeEach(() => clef_choices.mockReset());

  it("uses Clef-2 through Cloudflare AI Gateway and maps rejected person signups", async () => {
    clef_choices.mockResolvedValueOnce({
      verdict: {
        choice: "reject",
        probabilities: { allow: 0.04, reject: 0.96 },
        confidence: 0.92,
      },
      category: { choice: "fake_name", probabilities: { fake_name: 0.9 } },
      field: { choice: "first_name", probabilities: { first_name: 0.95 } },
    });

    const out = await evaluate({
      first_name: "asdfasdf",
      last_name: "Smith",
      email: "a@example.com",
    });

    expect(SPAM_MODEL).toBe("@cf/cloudflare/clef-2");
    expect(out).toEqual({
      is_spam: true,
      spam_score: 0.96,
      category: "fake_name",
      explanation: "Enter your real first name.",
      field: "first_name",
    });
    expect(clef_choices).toHaveBeenCalledWith(
      { first_name: "asdfasdf", last_name: "Smith", email: "a@example.com" },
      expect.objectContaining({
        verdict: expect.any(Object),
        category: expect.any(Object),
        field: expect.any(Object),
      }),
      SPAM_TIMEOUT_MS
    );
  });

  it("ignores Clef category and field answers when a person signup is allowed", async () => {
    clef_choices.mockResolvedValueOnce({
      verdict: {
        choice: "allow",
        probabilities: { allow: 0.98, reject: 0.02 },
        confidence: 0.96,
      },
      category: { choice: "suspicious_email", probabilities: {} },
      field: { choice: "email", probabilities: {} },
    });

    const out = await evaluate({
      first_name: "Maria",
      last_name: "Santos",
      email: "maria.santos@gmail.com",
    });

    expect(out).toEqual({
      is_spam: false,
      spam_score: 0.02,
      category: null,
      explanation: "",
      field: null,
    });
  });

  it("maps disposable email and ad-copy rejections to field-specific messages", async () => {
    clef_choices.mockResolvedValueOnce({
      verdict: {
        choice: "reject",
        probabilities: { allow: 0.05, reject: 0.95 },
      },
      category: { choice: "suspicious_email", probabilities: {} },
      field: { choice: "email", probabilities: {} },
    });

    expect(
      await evaluate_org({
        o_name: "Green Earth Relief",
        email: "apply@guerrillamail.com",
      })
    ).toEqual({
      is_spam: true,
      spam_score: 0.95,
      category: "suspicious_email",
      explanation: "Use a personal or work email address.",
      field: "email",
    });

    clef_choices.mockResolvedValueOnce({
      verdict: {
        choice: "reject",
        probabilities: { allow: 0.01, reject: 0.99 },
      },
      category: { choice: "spam", probabilities: {} },
      field: { choice: "o_name", probabilities: {} },
    });

    expect(
      await evaluate_org({
        o_name: "Best SEO Backlinks $49 https://rankfast.io",
        email: "sales@rankfast.io",
      })
    ).toEqual({
      is_spam: true,
      spam_score: 0.99,
      category: "spam",
      explanation: "Remove links or promotional text.",
      field: "o_name",
    });

    clef_choices.mockResolvedValueOnce({
      verdict: { choice: "reject", probabilities: { reject: 0.91 } },
      category: { choice: "profanity", probabilities: {} },
      field: { choice: "last_name", probabilities: {} },
    });
    expect(
      await evaluate({
        first_name: "John",
        last_name: "Badword",
        email: "john@example.com",
      })
    ).toMatchObject({
      is_spam: true,
      field: "last_name",
      explanation: "Remove inappropriate language.",
    });

    clef_choices.mockResolvedValueOnce({
      verdict: { choice: "reject", probabilities: { reject: 0.89 } },
      category: { choice: "fake_name", probabilities: {} },
      field: { choice: "last_name", probabilities: {} },
    });
    expect(
      await evaluate({
        first_name: "John",
        last_name: "asdfasdf",
        email: "john@example.com",
      })
    ).toMatchObject({
      is_spam: true,
      field: "last_name",
      explanation: "Enter your real last name.",
    });

    clef_choices.mockResolvedValueOnce({
      verdict: { choice: "reject", probabilities: { reject: 0.88 } },
      category: { choice: "test_account", probabilities: {} },
      field: { choice: "email", probabilities: {} },
    });
    expect(
      await evaluate({
        first_name: "Test",
        last_name: "User",
        email: "test@test.com",
      })
    ).toMatchObject({
      is_spam: true,
      field: "email",
      explanation: "Enter a valid email address.",
    });

    clef_choices.mockResolvedValueOnce({
      verdict: { choice: "reject", probabilities: { reject: 0.9 } },
      category: { choice: "fake_name", probabilities: {} },
      field: { choice: "o_name", probabilities: {} },
    });
    expect(
      await evaluate_org({
        o_name: "qwerqwer12345",
        email: "hello@gmail.com",
      })
    ).toMatchObject({
      is_spam: true,
      field: "o_name",
      explanation: "Enter your organization's real name.",
    });
  });

  it("returns undefined (fails open) when Clef has no answer", async () => {
    clef_choices.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    expect(
      await evaluate({
        first_name: "Maria",
        last_name: "Santos",
        email: "maria@example.org",
      })
    ).toBeUndefined();
    expect(
      await evaluate_org({
        o_name: "Hope Community Trust",
        email: "director@hopecommunity.org",
      })
    ).toBeUndefined();
  });
});
