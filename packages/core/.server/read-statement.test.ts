import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ api_key: "test-key" as string | undefined }));
vi.mock("./env", () => ({ anthropic: env }));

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

/** the requests that would have reached the claude api */
const sent: { url: string; headers: Headers; body: any }[] = [];
const claude = vi.fn<() => Response>();

const message = (text: string, stop_reason = "end_turn") =>
  Response.json({
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-haiku-5-5",
    content: [
      { type: "thinking", thinking: "", signature: "s" },
      { type: "text", text },
    ],
    stop_reason,
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  });
const refusal = (status: number, type: string) =>
  Response.json(
    { type: "error", error: { type, message: `no: ${NAME}` } },
    // not worth a second try, as the api says it
    { status, headers: { "x-should-retry": "false" } }
  );

beforeEach(() => {
  env.api_key = "test-key";
  sent.length = 0;
  claude.mockReset().mockReturnValue(message(JSON.stringify(ANSWER)));
  report_error.mockReset();
  get_private.mockReset().mockImplementation(async () => ({
    statusCode: 200,
    stream: new Response("%PDF-1.7").body,
    blob: { contentType: "application/pdf" },
  }));
  vi.stubGlobal("fetch", async (url: string | URL, init: RequestInit) => {
    sent.push({
      url: `${url}`,
      headers: new Headers(init.headers),
      body: JSON.parse(`${init.body}`),
    });
    return claude();
  });
});
afterEach(() => vi.unstubAllGlobals());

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
    const [req] = sent;
    expect(req.url).toBe("https://api.anthropic.com/v1/messages");
    expect(req.headers.get("authorization")).toBe("Bearer test-key");
    const [pdf, ask] = req.body.messages[0].content;
    expect(atob(pdf.source.data)).toBe("%PDF-1.7");
    expect(ask.text).toContain(NAME);
    expect(report_error).not.toHaveBeenCalled();
  });

  it("without a name to compare, keeps no verdict", async () => {
    const res = await read_statement(REF, undefined);

    expect(res).toMatchObject({ name_sent: null, name_matches: null });
    expect(res.read?.account_holder).toBe(NAME);
  });

  it("a statement that prints no holder keeps no verdict", async () => {
    claude.mockReturnValue(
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
    claude.mockReturnValue(message(JSON.stringify(none)));

    expect(await read_statement(REF, NAME)).toEqual(UNREAD);
    expect(report_error).not.toHaveBeenCalled();
  });

  it.each<[string, () => void]>([
    [
      "a refused key",
      () => claude.mockReturnValue(refusal(401, "authentication_error")),
    ],
    [
      "a rate limit",
      () => claude.mockReturnValue(refusal(429, "rate_limit_error")),
    ],
    [
      "an answer cut short",
      () => claude.mockReturnValue(message('{"account', "max_tokens")),
    ],
    [
      "an answer that isn't the form's",
      () => claude.mockReturnValue(message("{}")),
    ],
    [
      "no key",
      () => {
        env.api_key = undefined;
      },
    ],
    [
      "a statement storage doesn't have",
      () => get_private.mockResolvedValue(null),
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
      expect(`${err}`).not.toContain(NAME);
    }
  );
});
