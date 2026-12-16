import { beforeEach, describe, expect, it, vi } from "vitest";

const generate_json = vi.hoisted(() => vi.fn());
vi.mock("$/cloudflare-ai", () => ({ generate_json }));

import { evaluate, evaluate_org, SPAM_MODEL } from "./evaluate";

describe("signup spam evaluation", () => {
  beforeEach(() => generate_json.mockReset());

  it("routes person signup checks through Cloudflare AI Gateway with SPAM_MODEL", async () => {
    const verdict = {
      is_spam: true,
      spam_score: 0.94,
      category: "fake_name",
      explanation: "Please enter your real first name",
      field: "first_name",
    };
    generate_json.mockResolvedValueOnce(verdict);

    const out = await evaluate({
      first_name: "asdfasdf",
      last_name: "Smith",
      email: "a@example.com",
    });

    expect(out).toEqual(verdict);
    expect(SPAM_MODEL).toBe("@cf/meta/llama-3.3-70b-instruct-fp8-fast");
    expect(generate_json).toHaveBeenCalledWith(
      expect.objectContaining({
        model: SPAM_MODEL,
        prompt: "First: asdfasdf\nLast: Smith\nEmail: a@example.com",
      })
    );
  });

  it("routes organization lead checks through Cloudflare AI Gateway with SPAM_MODEL", async () => {
    const verdict = {
      is_spam: false,
      spam_score: 0.02,
      category: null,
      explanation: "Valid nonprofit organization",
      field: null,
    };
    generate_json.mockResolvedValueOnce(verdict);

    const out = await evaluate_org({
      o_name: "Hope Community Trust",
      email: "director@hopecommunity.org",
    });

    expect(out).toEqual(verdict);
    expect(generate_json).toHaveBeenCalledWith(
      expect.objectContaining({
        model: SPAM_MODEL,
        prompt:
          "Organization: Hope Community Trust\nEmail: director@hopecommunity.org",
      })
    );
  });
});
