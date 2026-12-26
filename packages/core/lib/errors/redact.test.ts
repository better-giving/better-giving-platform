import { describe, expect, test } from "vitest";
import { redact, redact_text } from "./redact";

const TOKEN = "Zq3vY8pR2mK7tW1xN5bH9cJ4dF6gL0sA-_eUoIiPyQr";

describe("redact", () => {
  test("replaces the token in query strings, legacy paths, full urls, and with hashes", () => {
    for (const [raw, out] of [
      [`/photo-upload?token=${TOKEN}`, "/photo-upload?token=[redacted]"],
      [
        `https://www.better.giving/photo-upload?token=${TOKEN}&_data=x`,
        "https://www.better.giving/photo-upload?token=[redacted]&_data=x",
      ],
      [
        `GET /photo-upload?x=1&token=${TOKEN}#top 404`,
        "GET /photo-upload?x=1&token=[redacted]#top 404",
      ],
      [
        `/photo-upload.data?token=${TOKEN}&_routes=routes%2Fphoto-upload`,
        "/photo-upload.data?token=[redacted]&_routes=routes%2Fphoto-upload",
      ],
      [`/photo-upload/?token=${TOKEN}`, "/photo-upload/?token=[redacted]"],
      [
        `/photo-upload/_.data?token=${TOKEN}&_routes=routes%2Fphoto-upload`,
        "/photo-upload/_.data?token=[redacted]&_routes=routes%2Fphoto-upload",
      ],
      [`/Photo-Upload?token=${TOKEN}`, "/Photo-Upload?token=[redacted]"],
      [
        `/photo-upload?token=${TOKEN}&token=second`,
        "/photo-upload?token=[redacted]&token=[redacted]",
      ],
      [`/photo-upload?%74oken=${TOKEN}`, "/photo-upload?%74oken=[redacted]"],
      ["/photo-upload?token=", "/photo-upload?token="],
      [
        `https://www.better.giving/bank-confirm?token=${TOKEN}`,
        "https://www.better.giving/bank-confirm?token=[redacted]",
      ],
      [
        `/bank-confirm.data?token=${TOKEN}&_routes=routes%2Fbank-confirm`,
        "/bank-confirm.data?token=[redacted]&_routes=routes%2Fbank-confirm",
      ],
      [
        `/login/reset?type=set-password&email=a%40b.co&token=${TOKEN}`,
        "/login/reset?type=set-password&email=a%40b.co&token=[redacted]",
      ],
      [
        `/Login/Reset/_.data?type=set-password&token=${TOKEN}`,
        "/Login/Reset/_.data?type=set-password&token=[redacted]",
      ],
      [
        `https://www.better.giving/api/auth/reset-password/${TOKEN}?callbackURL=x`,
        "https://www.better.giving/api/auth/reset-password/[redacted]?callbackURL=x",
      ],
      [`/photo-upload/${TOKEN}`, "/photo-upload/[redacted]"],
      [
        `https://www.better.giving/photo-upload/${TOKEN}?_data=x`,
        "https://www.better.giving/photo-upload/[redacted]?_data=x",
      ],
      [
        `GET /photo-upload/${TOKEN}#top 404`,
        "GET /photo-upload/[redacted]#top 404",
      ],
      ["/photo-upload/", "/photo-upload/"],
      [
        `https://hope.better.giving/photo/${TOKEN}`,
        "https://hope.better.giving/photo/[redacted]",
      ],
      [
        `Location: https://hope.better.giving/gift/${TOKEN}?payment=don-1`,
        "Location: https://hope.better.giving/gift/[redacted]?payment=don-1",
      ],
      // a source path or asset url is not a credential
      [
        "at x (/app/src/components/photo/avatar.tsx:12:3)",
        "at x (/app/src/components/photo/avatar.tsx:12:3)",
      ],
      ["GET /assets/photo/hero.jpg 404", "GET /assets/photo/hero.jpg 404"],
      ["/campaigns/abc", "/campaigns/abc"],
    ]) {
      expect(redact_text(raw!)).toBe(out);
    }
  });

  // the shape `beforeSend` hands over: request, breadcrumbs, exception values
  test("walks an event and leaves the original untouched", () => {
    const event = {
      request: { url: `https://bg.test/photo-upload?token=${TOKEN}` },
      breadcrumbs: [
        {
          category: "navigation",
          data: { to: `/photo-upload?token=${TOKEN}` },
        },
      ],
      exception: { values: [{ value: `at /photo-upload?token=${TOKEN}` }] },
      level: "error",
    };
    const copy = JSON.parse(JSON.stringify(event));

    const out = redact(event);

    expect(JSON.stringify(out)).not.toContain(TOKEN);
    expect(out.request.url).toBe(
      "https://bg.test/photo-upload?token=[redacted]"
    );
    expect(out.breadcrumbs[0]!.data.to).toBe("/photo-upload?token=[redacted]");
    expect(event).toEqual(copy);
  });

  test("clones and redacts an Error's message, stack and cause without mutating the original", () => {
    const inner = new Error(`at /login/reset?type=set-password&token=${TOKEN}`);
    const outer = new Error(`failed on /photo-upload?token=${TOKEN}`, {
      cause: inner,
    });

    const out = redact(outer);

    expect(out).not.toBe(outer);
    expect(out.message).toBe("failed on /photo-upload?token=[redacted]");
    expect(out.stack).not.toContain(TOKEN);
    expect((out.cause as Error).message).toBe(
      "at /login/reset?type=set-password&token=[redacted]"
    );
    expect((out.cause as Error).stack).not.toContain(TOKEN);
    expect(outer.message).toContain(TOKEN);
    expect(inner.message).toContain(TOKEN);
  });

  test("returns a value with no token as the same object, and survives a cycle", () => {
    const clean: Record<string, unknown> = { url: "/campaigns/abc" };
    clean.self = clean;
    expect(redact(clean)).toBe(clean);
    const err = new Error("boom");
    expect(redact(err)).toBe(err);
  });
});
