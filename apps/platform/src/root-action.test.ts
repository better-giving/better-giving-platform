import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";

const report_error = vi.hoisted(() => vi.fn());
const verify_turnstile = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ ok: true })
);
vi.mock("@/errors/report", () => ({ report_error }));
vi.mock("$/turnstile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("$/turnstile")>()),
  verify_turnstile,
}));
vi.mock("$/env", () => ({
  hubspot: {
    access_token: "pat-1",
    forms_api: "https://api.hsforms.com",
    portal_id: "p1",
    subs_form_id: "f1",
  },
  stage: "production",
}));

const { action } = await import("./root-action");

const fetch_mock = vi.fn();
vi.stubGlobal("fetch", fetch_mock);

const run = (request: Request) =>
  (action as (a: unknown) => Promise<unknown>)({
    request,
    params: {},
    context: {},
  });

const form = (fields: Record<string, string>) =>
  new Request("http://x/", {
    method: "POST",
    body: new URLSearchParams(fields),
  });

beforeEach(() => {
  fetch_mock.mockReset();
  report_error.mockReset();
  verify_turnstile.mockReset();
  verify_turnstile.mockResolvedValue({ ok: true });
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe("root action", () => {
  test("a json post is a 400, not a throw", async () => {
    const res = (await run(
      new Request("http://x/?rest_route=/batch/v1", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ requests: [] }),
      })
    )) as Response;

    expect(res.status).toBe(400);
    expect(fetch_mock).not.toHaveBeenCalled();
  });

  test("a post with no content type is a 400", async () => {
    const res = (await run(
      new Request("http://x/", { method: "POST" })
    )) as Response;

    expect(res.status).toBe(400);
  });

  test("a multipart post with no boundary is a 400, not a throw", async () => {
    const res = (await run(
      new Request("http://x/", {
        method: "POST",
        headers: { "content-type": "multipart/form-data" },
        body: "intent=subscribe",
      })
    )) as Response;

    expect(res.status).toBe(400);
    expect(report_error).not.toHaveBeenCalled();
  });

  test("an unknown intent is a 400", async () => {
    const res = (await run(form({ intent: "nope" }))) as Response;

    expect(res.status).toBe(400);
  });

  test("a subscribe submits the email to the hubspot form", async () => {
    fetch_mock.mockResolvedValue(new Response("{}", { status: 200 }));

    await expect(
      run(form({ intent: "subscribe", email: "a@b.co" }))
    ).resolves.toBe("success");

    const [url, init] = fetch_mock.mock.calls[0]!;
    expect(url).toBe(
      "https://api.hsforms.com/submissions/v3/integration/submit/p1/f1"
    );
    expect(new Headers(init.headers).has("authorization")).toBe(false);
    expect(JSON.parse(init.body)).toEqual({
      fields: [{ name: "email", value: "a@b.co" }],
    });
  });

  test("a mixed-case multipart content type subscribes", async () => {
    fetch_mock.mockResolvedValue(new Response("{}", { status: 200 }));
    const body = [
      "--b1",
      'Content-Disposition: form-data; name="intent"',
      "",
      "subscribe",
      "--b1",
      'Content-Disposition: form-data; name="email"',
      "",
      "a@b.co",
      "--b1--",
      "",
    ].join("\r\n");

    await expect(
      run(
        new Request("http://x/", {
          method: "POST",
          headers: { "content-type": "Multipart/Form-Data; boundary=b1" },
          body,
        })
      )
    ).resolves.toBe("success");
    expect(fetch_mock).toHaveBeenCalledOnce();
  });

  test("an invalid email answers the field error and submits nothing", async () => {
    const res = (await run(
      form({ intent: "subscribe", email: "not-an-email" })
    )) as { errors?: Record<string, unknown> };

    expect(res.errors).toHaveProperty("email");
    expect(fetch_mock).not.toHaveBeenCalled();
  });

  test("a refused submission reports and answers error", async () => {
    fetch_mock.mockResolvedValue(new Response("nope", { status: 500 }));

    await expect(
      run(form({ intent: "subscribe", email: "a@b.co" }))
    ).resolves.toBe("error");
    expect(report_error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ name: "HubspotError", code: 500 }),
      { during: "newsletter signup" }
    );
  });

  test("rejects subscribe and calls nothing when Turnstile fails", async () => {
    verify_turnstile.mockResolvedValueOnce({ ok: false, reason: "rejected" });

    await expect(
      run(
        form({
          intent: "subscribe",
          email: "a@b.co",
          "cf-turnstile-response": "tok_news",
        })
      )
    ).resolves.toBe("turnstile-error");
    expect(verify_turnstile).toHaveBeenCalledWith(
      expect.objectContaining({ token: "tok_news", action: "newsletter" })
    );
    expect(fetch_mock).not.toHaveBeenCalled();
  });
});
