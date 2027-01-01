import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  ai: undefined as { run: ReturnType<typeof vi.fn> } | undefined,
  gateway_id: "bg-platform-staging" as string | undefined,
}));

vi.mock("./cloudflare", () => ({
  worker_bindings: () => (state.ai ? { AI: state.ai } : {}),
}));

vi.mock("./env", () => ({
  ai_gateway: {
    get id() {
      return state.gateway_id;
    },
  },
}));

import {
  AiGatewayError,
  error_codes_of,
  http_gateway_error,
  run_gateway_json,
} from "./cloudflare-ai";

describe("run_gateway_json", () => {
  beforeEach(() => {
    state.ai = { run: vi.fn() };
    state.gateway_id = "bg-platform-staging";
  });

  afterEach(() => vi.restoreAllMocks());

  it("calls env.AI.run with gateway id and unwraps { success, result }", async () => {
    state.ai!.run.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, result: { ok: 1 } }), {
        status: 200,
      })
    );

    const out = await run_gateway_json(
      "@cf/cloudflare/clef-2",
      { model: "clef-2" },
      { timeout_ms: 800 }
    );
    expect(out).toEqual({ ok: 1 });
    expect(state.ai!.run).toHaveBeenCalledWith(
      "@cf/cloudflare/clef-2",
      { model: "clef-2" },
      expect.objectContaining({
        gateway: { id: "bg-platform-staging" },
        returnRawResponse: true,
        signal: expect.any(AbortSignal),
      })
    );
  });

  it("keeps a confidential call out of the gateway's log and cache", async () => {
    state.ai!.run.mockResolvedValueOnce(Response.json({ ok: 1 }));

    await run_gateway_json(
      "anthropic/claude-sonnet-5.6",
      {},
      { timeout_ms: 800, confidential: true }
    );
    expect(state.ai!.run.mock.calls[0][2].gateway).toEqual({
      id: "bg-platform-staging",
      collectLog: false,
      skipCache: true,
    });
  });

  it("throws AiGatewayError when AI binding or AI_GATEWAY_ID is missing", async () => {
    state.ai = undefined;
    await expect(
      run_gateway_json("@cf/cloudflare/clef-2", {}, { timeout_ms: 800 })
    ).rejects.toThrow(/Cloudflare AI binding or AI_GATEWAY_ID not set/);

    state.ai = { run: vi.fn() };
    state.gateway_id = undefined;
    await expect(
      run_gateway_json("@cf/cloudflare/clef-2", {}, { timeout_ms: 800 })
    ).rejects.toBeInstanceOf(AiGatewayError);
    state.gateway_id = "placeholder";
    await expect(
      run_gateway_json("@cf/cloudflare/clef-2", {}, { timeout_ms: 800 })
    ).rejects.toBeInstanceOf(AiGatewayError);
    expect(state.ai.run).not.toHaveBeenCalled();
  });

  it("throws retryable AiGatewayError on 503 and non-retryable on 402", async () => {
    state.ai!.run.mockResolvedValueOnce(
      new Response("service unavailable", { status: 503 })
    );
    await expect(
      run_gateway_json("@cf/cloudflare/clef-2", {}, { timeout_ms: 800 })
    ).rejects.toMatchObject({
      name: "AiGatewayError",
      status: 503,
      retryable: true,
    });

    state.ai!.run.mockResolvedValueOnce(
      new Response("insufficient credits", { status: 402 })
    );
    await expect(
      run_gateway_json("@cf/cloudflare/clef-2", {}, { timeout_ms: 800 })
    ).rejects.toMatchObject({
      name: "AiGatewayError",
      status: 402,
      retryable: false,
    });
  });

  it("rejects Cloudflare AI Gateway error envelopes without treating HTTP 200 as an error status", async () => {
    state.ai!.run.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: false,
          errors: [{ code: 2001, message: "gateway not found" }],
        }),
        { status: 200 }
      )
    );

    const err = await run_gateway_json(
      "@cf/cloudflare/clef-2",
      {},
      { timeout_ms: 800 }
    ).catch((e) => e);
    expect(err).toBeInstanceOf(AiGatewayError);
    if (!(err instanceof AiGatewayError)) throw err;
    expect(err.message).toContain("2001");
    expect(err.message).toContain("gateway not found");
    expect(err.status).toBeUndefined();
  });

  it("keeps raw error text and embedded numbers out of AiGatewayError when confidential is set", async () => {
    state.ai!.run.mockResolvedValueOnce(
      new Response(
        '{"type":"error","error":{"type":"billing_error","message":"secret-acct-999 ZIP 90210"}}',
        {
          status: 402,
        }
      )
    );

    const err = await run_gateway_json(
      "anthropic/claude-sonnet-5.6",
      {},
      { timeout_ms: 800, confidential: true }
    ).catch((e) => e);
    expect(err).toBeInstanceOf(AiGatewayError);
    if (!(err instanceof AiGatewayError)) throw err;
    expect(err.status).toBe(402);
    expect(err.safe_code).toBe("error billing_error");
    expect(err.message).toContain("billing_error");
    expect(err.message).not.toContain("secret-acct-999");
    expect(err.message).not.toContain("90210");
  });

  it("redacts confidential HTTP 200 gateway error envelopes and invalid JSON bodies", async () => {
    state.ai!.run.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: false,
          errors: [{ code: 2001, message: "holder Jane Doe account 99887766" }],
        }),
        { status: 200 }
      )
    );
    const envelope_err = await run_gateway_json(
      "anthropic/claude-sonnet-5.6",
      {},
      { timeout_ms: 800, confidential: true }
    ).catch((e) => e);
    expect(envelope_err).toBeInstanceOf(AiGatewayError);
    if (!(envelope_err instanceof AiGatewayError)) throw envelope_err;
    expect(envelope_err.safe_code).toBe("2001");
    expect(envelope_err.message).not.toContain("Jane Doe");
    expect(envelope_err.message).not.toContain("99887766");

    state.ai!.run.mockResolvedValueOnce(
      new Response("<html>Account 99887766 gateway error</html>", {
        status: 200,
      })
    );
    const parse_err = await run_gateway_json(
      "anthropic/claude-sonnet-5.6",
      {},
      { timeout_ms: 800, confidential: true }
    ).catch((e) => e);
    expect(parse_err).toBeInstanceOf(AiGatewayError);
    if (!(parse_err instanceof AiGatewayError)) throw parse_err;
    expect(parse_err.safe_code).toBe("invalid_json");
    expect(parse_err.message).not.toContain("99887766");
  });

  it("extracts documented gateway codes while ignoring multi-word quoted strings", () => {
    expect(
      error_codes_of('{"code": "1234 Main", "type": "bank statement"}')
    ).toBe("");
    expect(error_codes_of("AiGatewayError: 7003: User Input Error")).toBe(
      "7003"
    );
  });

  it("enforces timeout even if the binding ignores AbortSignal", async () => {
    state.ai!.run.mockImplementationOnce(() => new Promise(() => {}));
    const started = Date.now();
    await expect(
      run_gateway_json("@cf/cloudflare/clef-2", {}, { timeout_ms: 40 })
    ).rejects.toMatchObject({ name: "TimeoutError" });
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("cancels the response stream if a late Response resolves after timeout", async () => {
    let resolve_run!: (value: Response) => void;
    state.ai!.run.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolve_run = resolve;
        })
    );

    await expect(
      run_gateway_json("@cf/cloudflare/clef-2", {}, { timeout_ms: 20 })
    ).rejects.toMatchObject({ name: "TimeoutError" });

    const cancel = vi.fn(async () => {});
    const late = new Response(
      new ReadableStream({
        cancel,
      }),
      { status: 200 }
    );
    const get_reader_spy = vi.spyOn(late.body!, "getReader");
    resolve_run(late);
    await new Promise((r) => setTimeout(r, 10));

    expect(cancel).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledWith(
      expect.objectContaining({ name: "TimeoutError" })
    );
    expect(get_reader_spy).not.toHaveBeenCalled();
  });

  it("cancels the active reader when headers arrive promptly but a 200 body stalls mid-stream", async () => {
    const cancel = vi.fn(async () => {});
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"success":true,'));
      },
      cancel,
    });
    state.ai!.run.mockResolvedValueOnce(new Response(stream, { status: 200 }));

    await expect(
      run_gateway_json("@cf/cloudflare/clef-2", {}, { timeout_ms: 20 })
    ).rejects.toMatchObject({ name: "TimeoutError" });

    expect(cancel).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledWith(
      expect.objectContaining({ name: "TimeoutError" })
    );
    expect(stream.locked).toBe(false);
  });

  it("cancels the active reader when headers arrive promptly but an error body stalls", async () => {
    const cancel = vi.fn(async () => {});
    const stream = new ReadableStream({ cancel });
    state.ai!.run.mockResolvedValueOnce(new Response(stream, { status: 503 }));

    await expect(
      run_gateway_json("@cf/cloudflare/clef-2", {}, { timeout_ms: 20 })
    ).rejects.toMatchObject({ name: "TimeoutError" });

    expect(cancel).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledWith(
      expect.objectContaining({ name: "TimeoutError" })
    );
    expect(stream.locked).toBe(false);
  });

  it("rethrows abort reason from http_gateway_error when aborted mid-body", async () => {
    const controller = new AbortController();
    const cancel = vi.fn(async () => {});
    const res = new Response(new ReadableStream({ cancel }), { status: 503 });
    const err = new DOMException("Timed out", "TimeoutError");

    const pending = http_gateway_error(
      "@cf/cloudflare/clef-2",
      res,
      controller.signal
    );
    controller.abort(err);

    await expect(pending).rejects.toBe(err);
    expect(cancel).toHaveBeenCalledWith(err);
  });
});
