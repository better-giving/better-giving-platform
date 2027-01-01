import { beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({
  id: "bg-platform-test" as string | undefined,
}));
vi.mock("./env", () => ({ ai_gateway: env }));

const run = vi.hoisted(() => vi.fn());
vi.mock("./cloudflare", () => ({ worker_bindings: () => ({ AI: { run } }) }));

const get_private = vi.hoisted(() => vi.fn());
vi.mock("./blob-store", () => ({ get_private }));

const report_error = vi.hoisted(() => vi.fn());
vi.mock("@/errors/report", () => ({ report_error }));

import { read_statement } from "./read-statement";

const REF = "r2://private/docs/u1/statement.pdf";
const NAME = "Asha Foundation";
const ANSWER = {
  account_holder: "Asha Foundation",
  bank_country: "BD",
  currency: "BDT",
  bank_name: "BRAC Bank",
  bank_code: "BRAKBDDH",
  account_number: "1501202033445566",
  holder_address: "12 Lake Road, Dhaka",
  name_matches: true,
};
const UNREAD = { read: null, name_sent: null, name_matches: null };

const message = (text: string, stop_reason = "end_turn") =>
  Response.json({
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-sonnet-5-6",
    content: [
      { type: "thinking", thinking: "", signature: "s" },
      { type: "text", text },
    ],
    stop_reason,
    usage: { input_tokens: 1, output_tokens: 1 },
  });
const api_error = (status: number, type: string) =>
  Response.json(
    { type: "error", error: { type, message: `no: ${NAME}` } },
    { status }
  );

beforeEach(() => {
  env.id = "bg-platform-test";
  run
    .mockReset()
    .mockImplementation(async () => message(JSON.stringify(ANSWER)));
  report_error.mockReset();
  get_private.mockReset().mockImplementation(async () => ({
    statusCode: 200,
    stream: new Response("%PDF-1.7").body,
    blob: { contentType: "application/pdf" },
  }));
});

describe("read_statement", () => {
  it("sends the pdf and the organization's name, and answers in the form's terms", async () => {
    const res = await read_statement(REF, NAME);

    expect(res).toEqual({
      read: {
        account_holder: "Asha Foundation",
        bank_country: "Bangladesh",
        currency: "BDT",
        bank_name: "BRAC Bank",
        bank_code: "BRAKBDDH",
        account_number: "1501202033445566",
        holder_address: "12 Lake Road, Dhaka",
      },
      name_sent: NAME,
      name_matches: true,
    });
    expect(get_private).toHaveBeenCalledWith(REF);
    const [, input] = run.mock.calls[0];
    const [pdf, ask] = input.messages[0].content;
    expect(atob(pdf.source.data)).toBe("%PDF-1.7");
    expect(ask.text).toContain(NAME);
    expect(report_error).not.toHaveBeenCalled();
  });

  it("asks the gateway to keep nothing of the statement", async () => {
    await read_statement(REF, NAME);

    expect(run.mock.calls[0][2].gateway).toEqual({
      id: "bg-platform-test",
      collectLog: false,
      skipCache: true,
    });
  });

  it("without a name to compare, keeps no verdict", async () => {
    const res = await read_statement(REF, undefined);

    expect(res).toMatchObject({ name_sent: null, name_matches: null });
    expect(res.read?.account_holder).toBe(NAME);
  });

  it("a statement that prints no holder keeps no verdict", async () => {
    run.mockResolvedValue(
      message(
        JSON.stringify({ ...ANSWER, account_holder: null, name_matches: false })
      )
    );
    const res = await read_statement(REF, NAME);

    expect(res).toMatchObject({ name_sent: null, name_matches: null });
    expect(res.read?.account_number).toBe(ANSWER.account_number);
  });

  it("a document that is no statement is unread, and nothing to report", async () => {
    const none = Object.fromEntries(Object.keys(ANSWER).map((k) => [k, null]));
    run.mockResolvedValue(message(JSON.stringify(none)));

    expect(await read_statement(REF, NAME)).toEqual(UNREAD);
    expect(report_error).not.toHaveBeenCalled();
  });

  it.each<[string, () => void]>([
    [
      "no credits left",
      () => run.mockResolvedValue(api_error(402, "billing_error")),
    ],
    [
      "a rate limit",
      () => run.mockResolvedValue(api_error(429, "rate_limit_error")),
    ],
    [
      "a binding that throws",
      () => run.mockRejectedValue(new Error(`7003: User Input Error ${NAME}`)),
    ],
    [
      "an answer cut short",
      () =>
        run.mockResolvedValue(message(JSON.stringify(ANSWER), "max_tokens")),
    ],
    [
      "a refusal",
      () => run.mockResolvedValue(message(JSON.stringify(ANSWER), "refusal")),
    ],
    [
      "an answer that isn't the form's",
      () =>
        run.mockResolvedValue(
          message(JSON.stringify({ ...ANSWER, name_matches: NAME }))
        ),
    ],
    ["an answer that isn't json", () => run.mockResolvedValue(message(NAME))],
    [
      "a body that is no message",
      () => run.mockResolvedValue(Response.json({ said: NAME })),
    ],
    [
      "no gateway",
      () => {
        env.id = undefined;
      },
    ],
    [
      "a statement storage doesn't have",
      () => get_private.mockResolvedValue(null),
    ],
    [
      "a stored file that isn't a pdf",
      () =>
        get_private.mockResolvedValue({
          statusCode: 200,
          stream: new Response("png").body,
          blob: { contentType: "image/png" },
        }),
    ],
  ])(
    "%s is unread, and reported without a status of its own",
    async (_, given) => {
      given();

      expect(await read_statement(REF, NAME)).toEqual(UNREAD);
      expect(report_error).toHaveBeenCalledOnce();
      const [err] = report_error.mock.calls[0];
      expect(err).not.toHaveProperty("status");
      // what the applicant sent stays out of the error tracker
      expect(`${err.stack}`).not.toContain(NAME);
    }
  );

  it("reports the status and the api's error type, never its message", async () => {
    run.mockResolvedValue(api_error(400, "invalid_request_error"));

    expect(await read_statement(REF, NAME)).toEqual(UNREAD);
    const [err] = report_error.mock.calls[0];
    expect(err.message).toContain("400");
    expect(err.message).toContain("invalid_request_error");
    expect(err.message).not.toContain(NAME);
  });

  it("keeps plain-text numeric binding error codes while omitting upstream prose", async () => {
    run.mockRejectedValue(
      new Error(`7003: User Input Error ${NAME} ZIP 90210`)
    );

    expect(await read_statement(REF, NAME)).toEqual(UNREAD);
    const [err] = report_error.mock.calls[0];
    expect(err.message).toContain("7003");
    expect(err.message).not.toContain(NAME);
    expect(err.message).not.toContain("90210");
  });

  it("leaves bank_country null when AI returns null instead of matching an empty country code", async () => {
    run.mockResolvedValue(
      message(
        JSON.stringify({ ...ANSWER, bank_country: null, bank_code: null })
      )
    );
    const res = await read_statement(REF, NAME);
    expect(res.read?.bank_country).toBeNull();
  });
});
