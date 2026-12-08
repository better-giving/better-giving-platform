import { afterEach, describe, expect, test, vi } from "vitest";
import { email_binding_transport, type IEmailBinding } from "./email-binding";

const mail = {
  from: { name: "Better Giving", email: "hi@example.org" },
  to: ["a@example.com"],
  bcc: [] as string[],
  subject: "Receipt",
  html: "<p>hi</p>",
  text: "hi",
};

const coded = (code: string) => Object.assign(new Error(code), { code });

afterEach(() => vi.restoreAllMocks());

describe("email binding transport", () => {
  test("sends the structured message and reports the message id", async () => {
    const send = vi.fn(async () => ({ messageId: "m-1" }));
    const t = email_binding_transport(() => ({ send }) as IEmailBinding);
    expect(await t.send_mail(mail)).toEqual({
      id: "m-1",
      response: "cloudflare email service",
    });
    expect(send).toHaveBeenCalledWith({
      from: mail.from,
      to: ["a@example.com"],
      bcc: undefined,
      subject: "Receipt",
      html: "<p>hi</p>",
      text: "hi",
    });
  });

  test("keeps a non-empty bcc", async () => {
    const send = vi.fn(async (_m: unknown) => ({ messageId: "m" }));
    const t = email_binding_transport(() => ({ send }) as IEmailBinding);
    await t.send_mail({ ...mail, bcc: ["admin@example.com"] });
    expect(send.mock.calls[0]?.[0]).toMatchObject({
      bcc: ["admin@example.com"],
    });
  });

  test("an unverified sending domain is logged clearly and rethrown for the caller to handle", async () => {
    const err = coded("E_SENDER_DOMAIN_NOT_AVAILABLE");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const t = email_binding_transport(
      () => ({ send: async () => Promise.reject(err) }) as IEmailBinding
    );
    await expect(t.send_mail(mail)).rejects.toBe(err);
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("E_SENDER_DOMAIN_NOT_AVAILABLE")
    );
    expect(t.is_credential_refusal(err)).toBe(true);
  });

  test("a bad recipient or a rate limit is not a sender refusal and is not logged as one", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const t = email_binding_transport(
      () =>
        ({
          send: async () => Promise.reject(coded("E_RATE_LIMIT_EXCEEDED")),
        }) as IEmailBinding
    );
    await expect(t.send_mail(mail)).rejects.toThrow("E_RATE_LIMIT_EXCEEDED");
    expect(t.is_credential_refusal(coded("E_RATE_LIMIT_EXCEEDED"))).toBe(false);
    expect(t.is_credential_refusal(new Error("x"))).toBe(false);
    expect(t.is_credential_refusal(null)).toBe(false);
    expect(log).not.toHaveBeenCalled();
  });

  test("a stage with no binding cannot send", async () => {
    const t = email_binding_transport(() => undefined);
    expect(t.can_send()).toBe(false);
    await expect(t.send_mail(mail)).rejects.toThrow("EMAIL binding not set");
  });
});
