import * as v from "valibot";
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
  generate_json,
  run_gateway_json,
} from "./cloudflare-ai";

const schema = v.strictObject({
  is_spam: v.pipe(v.boolean(), v.description("true=reject, false=allow")),
  spam_score: v.pipe(v.number(), v.description("0-1")),
  category: v.pipe(
    v.optional(v.picklist(["spam", "other"])),
    v.description("if spam")
  ),
  explanation: v.pipe(v.string(), v.description("short reason")),
});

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

  it("throws retryable AiGatewayError on 503 and non-retryable on 402", async () => {
    state.ai!.run.mockResolvedValueOnce(
      new Response("service unavailable", { status: 503 })
    );
    await expect(
      run_gateway_json(
        "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
        {},
        { timeout_ms: 800 }
      )
    ).rejects.toMatchObject({
      name: "AiGatewayError",
      status: 503,
      retryable: true,
    });

    state.ai!.run.mockResolvedValueOnce(
      new Response("insufficient credits", { status: 402 })
    );
    await expect(
      run_gateway_json(
        "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
        {},
        { timeout_ms: 800 }
      )
    ).rejects.toMatchObject({
      name: "AiGatewayError",
      status: 402,
      retryable: false,
    });
  });

  it("rejects Cloudflare AI Gateway error envelopes", async () => {
    state.ai!.run.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: false,
          errors: [{ code: 2001, message: "gateway not found" }],
        }),
        { status: 200 }
      )
    );

    await expect(
      run_gateway_json("@cf/cloudflare/clef-2", {}, { timeout_ms: 800 })
    ).rejects.toThrow(/gateway not found/);
  });

  it("enforces timeout even if the binding ignores AbortSignal", async () => {
    state.ai!.run.mockImplementationOnce(() => new Promise(() => {}));
    const started = Date.now();
    await expect(
      run_gateway_json("@cf/cloudflare/clef-2", {}, { timeout_ms: 40 })
    ).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe("generate_json", () => {
  beforeEach(() => {
    state.ai = { run: vi.fn() };
    state.gateway_id = "bg-platform-staging";
  });

  it("returns undefined under Vitest when unbound, and throws outside Vitest", async () => {
    state.ai = undefined;
    expect(
      await generate_json({
        model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
        schema,
        system: "sys",
        prompt: "hi",
      })
    ).toBeUndefined();

    state.ai = { run: vi.fn() };
    state.gateway_id = undefined;
    expect(
      await generate_json({
        model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
        schema,
        system: "sys",
        prompt: "hi",
      })
    ).toBeUndefined();
    expect(state.ai.run).not.toHaveBeenCalled();

    vi.stubEnv("VITEST", "");
    try {
      await expect(
        generate_json({
          model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
          schema,
          system: "sys",
          prompt: "hi",
        })
      ).rejects.toThrow(/Cloudflare AI binding or AI_GATEWAY_ID not set/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("sends native Workers AI JSON Mode schema without $schema and parses object responses", async () => {
    state.ai!.run.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          response: {
            is_spam: false,
            spam_score: 0.05,
            explanation: "Looks valid",
          },
        }),
        { status: 200 }
      )
    );

    const out = await generate_json({
      model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      schema,
      system: "sys prompt",
      prompt: "user prompt",
    });

    expect(out).toEqual({
      is_spam: false,
      spam_score: 0.05,
      explanation: "Looks valid",
    });

    const [model, input, opts] = state.ai!.run.mock.calls[0]!;
    expect(model).toBe("@cf/meta/llama-3.3-70b-instruct-fp8-fast");
    expect(opts).toMatchObject({
      gateway: { id: "bg-platform-staging" },
      returnRawResponse: true,
    });
    expect(input.max_tokens).toBe(512);
    expect(input.response_format.type).toBe("json_schema");
    expect(input.response_format.json_schema.type).toBe("object");
    expect(input.response_format.json_schema).not.toHaveProperty("$schema");
  });

  it("parses fenced JSON string responses from Workers AI", async () => {
    state.ai!.run.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          response:
            '```json\n{"is_spam":true,"spam_score":0.95,"category":"spam","explanation":"Use your real name"}\n```',
        }),
        { status: 200 }
      )
    );

    const out = await generate_json({
      model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      schema,
      system: "sys",
      prompt: "user",
    });

    expect(out).toEqual({
      is_spam: true,
      spam_score: 0.95,
      category: "spam",
      explanation: "Use your real name",
    });
  });

  it("retries once on 503 and does not retry on 402", async () => {
    state
      .ai!.run.mockResolvedValueOnce(new Response("busy", { status: 503 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            response: {
              is_spam: false,
              spam_score: 0.1,
              explanation: "ok",
            },
          }),
          { status: 200 }
        )
      );

    const out = await generate_json({
      model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      schema,
      system: "sys",
      prompt: "user",
    });
    expect(out?.is_spam).toBe(false);
    expect(state.ai!.run).toHaveBeenCalledTimes(2);

    state.ai!.run.mockClear();
    state.ai!.run.mockResolvedValueOnce(
      new Response("no credits", { status: 402 })
    );
    await expect(
      generate_json({
        model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
        schema,
        system: "sys",
        prompt: "user",
      })
    ).rejects.toBeInstanceOf(AiGatewayError);
    expect(state.ai!.run).toHaveBeenCalledTimes(1);
  });
});
