import { beforeEach, describe, expect, test, vi } from "vitest";

// --- mocks (hoisted) ---

// the provider seam. mocked at the binding rather than at the module so the
// two exports below are the real ones — which of them throws is the question.
const send = vi.hoisted(() => vi.fn());
const workers = vi.hoisted(() => ({
  env: { EMAIL: undefined as { send: unknown } | undefined },
}));
vi.mock("cloudflare:workers", () => workers);

const env = vi.hoisted(() => ({
  email: {
    sender_name: "Better Giving 🧪",
    optional: true,
    skip_reserved: false,
  },
}));
vi.mock("./env", () => env);

const render = vi.hoisted(() => vi.fn(async () => "<p>hi</p>"));
vi.mock("react-email", () => ({ render }));

const report_error = vi.hoisted(() => vi.fn());
vi.mock("@/errors/report", () => ({ report_error }));

// --- imports (after mocks) ---

import { send_email, send_email_or_throw, sender } from "./email";

// --- setup ---

const input = () => ({
  node: null as any,
  to: ["donor@test.com"],
  subject: "Your donation receipt",
});

/** a failure the provider itself reports, which is neither a sender-domain one
 * nor a skip */
const refusal = () =>
  Object.assign(new Error("rate limited"), { code: "E_RATE_LIMIT_EXCEEDED" });

beforeEach(() => {
  vi.clearAllMocks();
  workers.env.EMAIL = { send };
  env.email.sender_name = "Better Giving 🧪";
  env.email.optional = true;
  env.email.skip_reserved = false;
  send.mockResolvedValue({ messageId: "<m-1@bg>" });
});

describe("send_email", () => {
  test("forwards configured EMAIL_SENDER_NAME in from header and sender export", async () => {
    expect(sender).toBe("Better Giving 🧪 <hi@better.giving>");

    await send_email(input());
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        from: { name: "Better Giving 🧪", email: "hi@better.giving" },
      })
    );

    env.email.sender_name = "Better Giving 😇";
    await send_email(input());
    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({
        from: { name: "Better Giving 😇", email: "hi@better.giving" },
      })
    );
  });

  test("a refusal is reported rather than left in a log nobody reads", async () => {
    send.mockRejectedValueOnce(refusal());

    const res = await send_email(input());

    expect(res.data).toBeNull();
    expect(report_error).toHaveBeenCalledOnce();
  });

  test("the report carries the subject and no recipient", async () => {
    send.mockRejectedValueOnce(refusal());

    await send_email(input());

    // an error report is a third place a donor's address would live
    const [, ctx] = report_error.mock.calls[0]!;
    expect(ctx).toEqual({ subject: "Your donation receipt" });
  });

  test("a refusal stays non-fatal for the flows that opted into that", async () => {
    send.mockRejectedValueOnce(refusal());

    await expect(send_email(input())).resolves.toMatchObject({ data: null });
  });
});

describe("send_email_or_throw", () => {
  test("a refusal throws so the queue's retry can see it", async () => {
    send.mockRejectedValueOnce(refusal());

    await expect(send_email_or_throw(input())).rejects.toThrow("rate limited");
  });

  test("a send that went out returns the provider's record of it", async () => {
    const info = await send_email_or_throw(input());

    expect(info.id).toBe("<m-1@bg>");
  });
});

// the binding's code for a sending domain that is not onboarded yet
const sender_refusal = () =>
  Object.assign(new Error("sender not verified"), {
    code: "E_SENDER_NOT_VERIFIED",
  });

describe("when EMAIL_OPTIONAL is on, a sender that can't send", () => {
  test("a sender-domain refusal resolves both sends without a report", async () => {
    send.mockRejectedValue(sender_refusal());
    vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(send_email_or_throw(input())).resolves.toMatchObject({
      id: "skipped",
    });
    expect((await send_email(input())).error).toBeNull();
    expect(report_error).not.toHaveBeenCalled();
  });

  test("a missing binding resolves without trying the provider", async () => {
    workers.env.EMAIL = undefined;

    await expect(send_email_or_throw(input())).resolves.toMatchObject({
      id: "skipped",
    });
    expect(send).not.toHaveBeenCalled();
  });

  test("any other failure still throws", async () => {
    send.mockRejectedValueOnce(refusal());

    await expect(send_email_or_throw(input())).rejects.toThrow(/rate limited/);
  });
});

describe("when EMAIL_OPTIONAL is off, a sender that can't send", () => {
  beforeEach(() => {
    env.email.optional = false;
  });

  test("a sender-domain refusal throws for the queue's retry", async () => {
    send.mockRejectedValueOnce(sender_refusal());
    vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(send_email_or_throw(input())).rejects.toThrow(
      /sender not verified/
    );
    expect(report_error).toHaveBeenCalledOnce();
  });

  test("a missing binding still throws", async () => {
    workers.env.EMAIL = undefined;

    await expect(send_email_or_throw(input())).rejects.toThrow(
      /EMAIL binding not set/
    );
    expect(send).not.toHaveBeenCalled();
  });
});

describe("when EMAIL_SKIP_RESERVED is on", () => {
  beforeEach(() => {
    env.email.skip_reserved = true;
  });

  test.each([
    "donor@example.com",
    "DONOR@EXAMPLE.ORG",
    "sub@a.b.example.net",
    "admin@foo.test",
    "nobody@sub.invalid",
    "Jane Doe <jane@example.com>",
    "Jane Doe < jane@example.com >",
    "donor@example.com.",
  ])(
    "skips %s without rendering, sending, or logging address or subject",
    async (recipient) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const mail = {
        ...input(),
        to: [recipient],
        subject: "Private message from Ada Lovelace",
      };

      const res = await send_email(mail);

      expect(res).toEqual({
        data: { id: "skipped", response: "reserved test recipients" },
        error: null,
      });
      await expect(send_email_or_throw(mail)).resolves.toEqual({
        id: "skipped",
        response: "reserved test recipients",
      });
      expect(render).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(
        "mail not sent (reserved test recipients)"
      );
    }
  );

  test("skips without sending to staff bcc when every primary recipient is reserved", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const res = await send_email_or_throw({
      ...input(),
      to: ["admin@example.com"],
      bcc: ["bot-inbox@better-giving.dev"],
      subject: "Donation in honor of Rose Alvarez",
    });

    expect(res).toEqual({
      id: "skipped",
      response: "reserved test recipients",
    });
    expect(render).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      "mail not sent (reserved test recipients)"
    );
  });

  test("sends only to real recipients when mixed with reserved addresses in to and bcc", async () => {
    await send_email_or_throw({
      ...input(),
      to: ["fake@example.com", "real@charity.org", "Ghost <g@sub.test>"],
      bcc: ["staff@better-giving.dev", "bad@foo.invalid"],
    });

    expect(render).toHaveBeenCalled();
    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: ["real@charity.org"],
        bcc: ["staff@better-giving.dev"],
      })
    );
  });

  test("drops bcc when every bcc recipient is reserved and a real primary recipient remains", async () => {
    await send_email_or_throw({
      ...input(),
      to: ["real@charity.org"],
      bcc: ["staff@example.com"],
    });

    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: ["real@charity.org"],
        bcc: undefined,
      })
    );
  });

  test("keeps real domains that only resemble reserved ones and malformed strings without @", async () => {
    const recipients = [
      "a@myexample.com",
      "b@test.com",
      "c@invalid.org",
      '"x@example.com" <real@charity.org>',
      "not-an-email",
    ];

    await send_email_or_throw({ ...input(), to: recipients });

    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ to: recipients })
    );
  });
});

describe("when EMAIL_SKIP_RESERVED is off", () => {
  test("sends to reserved domains unchanged", async () => {
    env.email.skip_reserved = false;

    await send_email_or_throw({
      ...input(),
      to: ["donor@example.com", "admin@foo.test"],
      bcc: ["copy@example.org"],
    });

    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: ["donor@example.com", "admin@foo.test"],
        bcc: ["copy@example.org"],
      })
    );
  });
});

describe("outside workerd", () => {
  test("the transport loads where `cloudflare:workers` cannot, and cannot send", async () => {
    // what a node or bun script sees: the module does not resolve
    vi.resetModules();
    vi.doMock("cloudflare:workers", () => {
      throw new Error("Cannot find package 'cloudflare:workers'");
    });
    try {
      const t = await import("./email-transport");
      expect(t.can_send()).toBe(false);
      expect(t.cannot_send_reason).toBe("EMAIL binding not set");
      await expect(
        t.send_mail({
          from: { name: "a", email: "a@b.c" },
          to: ["d@e.f"],
          subject: "s",
          html: "h",
          text: "t",
        })
      ).rejects.toThrow("EMAIL binding not set");

      // blob storage shares the lookup: importing it works, using it says why
      const blob = await import("./blob-store");
      await expect(
        blob.put_private("docs/u/a.pdf", new Blob(["x"]), "application/pdf")
      ).rejects.toThrow("DOCS_BUCKET is only bound inside the worker");
    } finally {
      vi.doUnmock("cloudflare:workers");
      vi.resetModules();
    }
  });
});
