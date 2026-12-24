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

vi.mock("@/errors/report", () => ({ report_degraded: vi.fn() }));

import { report_degraded } from "@/errors/report";
import {
  CLEF_MODEL,
  CLEF_MODEL_INPUT,
  clef_choice,
  clef_choices,
} from "./clef";

const question = {
  instructions: "Which layout?",
  criteria: { poster: "short", letter: "long" },
};

const answered = (choice: unknown, status = 200) =>
  vi.fn(
    async () =>
      new Response(
        JSON.stringify({ answers: { q: { type: "choice", choice } } }),
        { status }
      )
  );

describe("clef_choice", () => {
  beforeEach(() => {
    state.ai = { run: vi.fn() };
    state.gateway_id = "bg-platform-staging";
    vi.mocked(report_degraded).mockClear();
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "");
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("returns the picked option via env.AI.run through Cloudflare AI Gateway", async () => {
    state.ai = { run: answered("letter") };
    expect(await clef_choice({ story_chars: 900 }, question)).toBe("letter");

    const [model, input, opts] = state.ai.run.mock.calls[0]!;
    expect(model).toBe(CLEF_MODEL);
    expect(input).toEqual({
      model: CLEF_MODEL_INPUT,
      state: { story_chars: 900 },
      questions: { q: { type: "choice", ...question } },
    });
    expect(opts).toMatchObject({
      gateway: { id: "bg-platform-staging" },
      returnRawResponse: true,
      signal: expect.any(AbortSignal),
    });
  });

  it("returns null without an AI binding or REST credentials and never calls out", async () => {
    state.ai = undefined;
    const fetch = answered("letter");
    vi.stubGlobal("fetch", fetch);
    expect(await clef_choice({}, question)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    expect(report_degraded).not.toHaveBeenCalled();
  });

  it("falls back to Cloudflare REST API outside Workers when CLI credentials are set", async () => {
    state.ai = undefined;
    vi.stubEnv("VITEST", "");
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acct-123");
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "tok-456");
    const fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            success: true,
            result: { answers: { q: { type: "choice", choice: "poster" } } },
          }),
          { status: 200 }
        )
    );
    vi.stubGlobal("fetch", fetch);

    expect(await clef_choice({ story_chars: 10 }, question)).toBe("poster");
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      `https://api.cloudflare.com/client/v4/accounts/acct-123/ai/run/${CLEF_MODEL}`
    );
    const headers = new Headers(init.headers);
    expect(headers.get("authorization")).toBe("Bearer tok-456");
    expect(headers.get("cf-aig-gateway-id")).toBe("bg-platform-staging");
  });

  it("returns null on an error status and reports degraded", async () => {
    state.ai = { run: answered("letter", 503) };
    expect(await clef_choice({}, question)).toBeNull();
    expect(report_degraded).toHaveBeenCalledWith(expect.any(Error), {
      model: CLEF_MODEL,
    });
  });

  it("returns null on an answer outside the criteria", async () => {
    state.ai = { run: answered("hub") };
    expect(await clef_choice({}, question)).toBeNull();
    expect(report_degraded).toHaveBeenCalledOnce();
  });

  it("returns null on a body that is not JSON", async () => {
    state.ai = {
      run: vi.fn(
        async () => new Response("<html>bad gateway</html>", { status: 200 })
      ),
    };
    expect(await clef_choice({}, question)).toBeNull();
    expect(report_degraded).toHaveBeenCalledOnce();
  });

  it("returns null on a runtime failure", async () => {
    state.ai = {
      run: vi.fn(async () => {
        throw new TypeError("binding failed");
      }),
    };
    expect(await clef_choice({}, question)).toBeNull();
    expect(report_degraded).toHaveBeenCalledOnce();
  });

  it("gives up at the timeout", async () => {
    state.ai = {
      run: vi.fn(
        (_model: string, _input: unknown, opts?: { signal?: AbortSignal }) =>
          new Promise((_, reject) =>
            opts?.signal?.addEventListener("abort", () =>
              reject(opts.signal?.reason)
            )
          )
      ),
    };
    const started = Date.now();
    expect(await clef_choice({}, question, 50)).toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
    expect(report_degraded).toHaveBeenCalledOnce();
  });

  it("gives up after 2000 ms when the caller sets no timeout", async () => {
    vi.useFakeTimers();
    try {
      state.ai = {
        run: vi.fn(
          (_model: string, _input: unknown, opts?: { signal?: AbortSignal }) =>
            new Promise((_, reject) =>
              opts?.signal?.addEventListener("abort", () =>
                reject(opts.signal?.reason)
              )
            )
        ),
      };
      const pending = clef_choice({}, question);
      await vi.advanceTimersByTimeAsync(1999);
      expect(report_degraded).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toBeNull();
      expect(report_degraded).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("clef_choices", () => {
  beforeEach(() => {
    state.ai = { run: vi.fn() };
    state.gateway_id = "bg-platform-staging";
    vi.mocked(report_degraded).mockClear();
  });

  it("evaluates multiple questions in one pass and returns probabilities and confidence", async () => {
    state.ai = {
      run: vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              model: "clef-2",
              answers: {
                verdict: {
                  type: "choice",
                  choice: "reject",
                  probabilities: {
                    allow: 0.01,
                    reject: 0.99,
                    unknown_key: 0.5,
                  },
                  confidence: 0.97,
                },
                field: {
                  type: "choice",
                  choice: "email",
                  probabilities: { name: 0.05, email: 0.95 },
                  confidence: 0.9,
                },
              },
            }),
            { status: 200 }
          )
      ),
    };

    const out = await clef_choices(
      { name: "Sarah", email: "a@mailinator.com" },
      {
        verdict: {
          instructions: "Allow or reject?",
          criteria: { allow: "ok", reject: "spam" },
        },
        field: {
          instructions: "Which field?",
          criteria: { name: "bad name", email: "bad email" },
        },
      },
      3000
    );

    expect(out).toEqual({
      verdict: {
        choice: "reject",
        probabilities: { allow: 0.01, reject: 0.99 },
        confidence: 0.97,
      },
      field: {
        choice: "email",
        probabilities: { name: 0.05, email: 0.95 },
        confidence: 0.9,
      },
    });
  });

  it("returns null and reports degraded if any question answers outside its criteria", async () => {
    state.ai = {
      run: vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              answers: {
                verdict: { type: "choice", choice: "allow" },
                field: { type: "choice", choice: "bogus" },
              },
            }),
            { status: 200 }
          )
      ),
    };

    const out = await clef_choices(
      {},
      {
        verdict: {
          instructions: "Allow or reject?",
          criteria: { allow: "ok", reject: "spam" },
        },
        field: {
          instructions: "Which field?",
          criteria: { name: "bad name", email: "bad email" },
        },
      }
    );

    expect(out).toBeNull();
    expect(report_degraded).toHaveBeenCalledOnce();
  });
});
