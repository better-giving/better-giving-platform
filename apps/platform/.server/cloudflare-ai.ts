import { toJsonSchema } from "@valibot/to-json-schema";
import * as v from "valibot";
import { worker_bindings } from "./cloudflare";
import { ai_gateway } from "./env";

export interface IAiRunOptions {
  gateway?: { id: string };
  returnRawResponse?: boolean;
  signal?: AbortSignal;
}

/** the subset of the Workers AI binding this app calls */
export interface IAiBinding {
  run(
    model: string,
    input: Record<string, unknown>,
    options?: IAiRunOptions
  ): Promise<unknown>;
}

export class AiGatewayError extends Error {
  readonly status?: number;
  readonly retryable: boolean;

  constructor(
    message: string,
    opts?: { status?: number; retryable?: boolean; cause?: unknown }
  ) {
    super(message, { cause: opts?.cause });
    this.name = "AiGatewayError";
    this.status = opts?.status;
    this.retryable = opts?.retryable ?? false;
  }
}

const is_retryable_status = (status: number) =>
  status === 408 || status === 429 || status >= 500;

/** Worker AI binding plus configured Cloudflare AI Gateway id, or null outside Workers */
export function ai_runtime(): { ai: IAiBinding; gateway_id: string } | null {
  const ai = worker_bindings()?.AI;
  const gateway_id = ai_gateway.id;
  if (!ai || !gateway_id) return null;
  return { ai, gateway_id };
}

const is_record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function unwrap_gateway_json(
  model: string,
  body: unknown,
  status?: number
): unknown {
  if (!is_record(body)) return body;
  if (body.name === "AiGatewayError" || body.success === false) {
    const errors = Array.isArray(body.errors)
      ? body.errors
      : Array.isArray(body.error)
        ? body.error
        : [];
    const detail = errors
      .map((e) =>
        is_record(e) && typeof e.message === "string" ? e.message : null
      )
      .filter(Boolean)
      .join("; ");
    throw new AiGatewayError(
      detail ? `${model}: ${detail}` : `${model} gateway error`,
      { status, retryable: status !== undefined && is_retryable_status(status) }
    );
  }
  if (body.success === true && "result" in body) return body.result;
  return body;
}

async function with_timeout<T>(
  timeout_ms: number,
  run: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const signal = AbortSignal.timeout(timeout_ms);
  let on_abort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    on_abort = () =>
      reject(signal.reason ?? new DOMException("Timed out", "TimeoutError"));
    if (signal.aborted) on_abort();
    else signal.addEventListener("abort", on_abort, { once: true });
  });
  try {
    return await Promise.race([run(signal), aborted]);
  } finally {
    if (on_abort) signal.removeEventListener("abort", on_abort);
  }
}

/** invokes a Workers AI model via `env.AI.run` through Cloudflare AI Gateway and returns parsed JSON */
export async function run_gateway_json(
  model: string,
  input: Record<string, unknown>,
  opts: {
    timeout_ms: number;
    runtime?: { ai: IAiBinding; gateway_id: string };
  }
): Promise<unknown> {
  const runtime = opts.runtime ?? ai_runtime();
  if (!runtime) {
    throw new AiGatewayError("Cloudflare AI binding or AI_GATEWAY_ID not set");
  }
  const run_opts: IAiRunOptions = {
    gateway: { id: runtime.gateway_id },
    returnRawResponse: true,
  };

  const raw = await with_timeout(opts.timeout_ms, (signal) =>
    runtime.ai.run(model, input, { ...run_opts, signal })
  );

  if (raw instanceof Response) {
    if (!raw.ok) {
      let detail = "";
      try {
        const text = await raw.text();
        if (text) detail = `: ${text.slice(0, 200)}`;
      } catch {
        // ignore body read error
      }
      throw new AiGatewayError(`${model} ${raw.status}${detail}`, {
        status: raw.status,
        retryable: is_retryable_status(raw.status),
      });
    }
    const body = await raw.json();
    return unwrap_gateway_json(model, body, raw.status);
  }

  return unwrap_gateway_json(model, raw);
}

function extract_chat_payload(body: unknown): unknown {
  if (!is_record(body)) return undefined;
  if (Array.isArray(body.choices) && is_record(body.choices[0])) {
    const msg = body.choices[0].message;
    if (is_record(msg)) {
      if (typeof msg.content === "string") return msg.content;
      if (Array.isArray(msg.content)) {
        const text = msg.content
          .map((part) =>
            is_record(part) && typeof part.text === "string" ? part.text : ""
          )
          .join("");
        if (text) return text;
      }
    }
  }
  if ("response" in body) return body.response;
  return undefined;
}

function strip_json_fence(text: string): string {
  const trimmed = text.trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1]!.trim() : trimmed;
}

export interface IGenerateJsonOptions<
  TSchema extends v.BaseSchema<unknown, unknown, v.BaseIssue<unknown>>,
> {
  model: string;
  schema: TSchema;
  system: string;
  prompt: string;
  temperature?: number;
  max_tokens?: number;
  timeout_ms?: number;
  max_retries?: number;
}

/** generates and validates structured JSON via Workers AI JSON Mode through Cloudflare AI Gateway */
export async function generate_json<
  TSchema extends v.BaseSchema<unknown, unknown, v.BaseIssue<unknown>>,
>(
  opts: IGenerateJsonOptions<TSchema>
): Promise<v.InferOutput<TSchema> | undefined> {
  const runtime = ai_runtime();
  if (!runtime) {
    if (process.env.VITEST) return undefined;
    throw new AiGatewayError("Cloudflare AI binding or AI_GATEWAY_ID not set");
  }

  const { $schema: _, ...json_schema } = toJsonSchema(opts.schema) as Record<
    string,
    unknown
  >;
  const input: Record<string, unknown> = {
    messages: [
      { role: "system", content: opts.system },
      { role: "user", content: opts.prompt },
    ],
    temperature: opts.temperature ?? 0,
    max_tokens: opts.max_tokens ?? 512,
    response_format: {
      type: "json_schema",
      json_schema,
    },
  };

  const max_retries = opts.max_retries ?? 1;
  const timeout_ms = opts.timeout_ms ?? 15_000;
  let last_error: unknown;

  for (let attempt = 0; attempt <= max_retries; attempt++) {
    try {
      const body = await run_gateway_json(opts.model, input, {
        timeout_ms,
        runtime,
      });
      const payload = extract_chat_payload(body);
      if (payload === undefined) {
        throw new AiGatewayError(`${opts.model} returned no message content`);
      }
      const parsed =
        typeof payload === "string"
          ? JSON.parse(strip_json_fence(payload))
          : payload;
      return v.parse(opts.schema, parsed);
    } catch (err) {
      last_error = err;
      const is_abort =
        err instanceof DOMException &&
        (err.name === "AbortError" || err.name === "TimeoutError");
      const retryable =
        !is_abort &&
        (err instanceof AiGatewayError
          ? err.retryable
          : err instanceof TypeError);
      if (!retryable || attempt === max_retries) throw err;
    }
  }

  throw last_error;
}
