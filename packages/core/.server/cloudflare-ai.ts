import { worker_bindings } from "./cloudflare";
import { ai_gateway } from "./env";

export interface IAiRunOptions {
  gateway?: { id: string; collectLog?: boolean; skipCache?: boolean };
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

/** Workers AI binding plus configured Cloudflare AI Gateway ID, or null outside Workers */
export function ai_runtime(): { ai: IAiBinding; gateway_id: string } | null {
  const ai = worker_bindings()?.AI;
  const gateway_id = ai_gateway.id;
  if (!ai || !gateway_id || gateway_id === "placeholder") return null;
  return { ai, gateway_id };
}

async function read_response_text(
  res: Response,
  signal?: AbortSignal,
  max_chars?: number
): Promise<string> {
  if (signal?.aborted) {
    void res.body?.cancel(signal.reason).catch(() => {});
    throw signal.reason;
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const on_abort = () => {
    void reader.cancel(signal?.reason).catch(() => {});
  };
  signal?.addEventListener("abort", on_abort, { once: true });
  const decoder = new TextDecoder();
  let text = "";
  let finished = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (signal?.aborted) throw signal.reason;
      if (done) {
        finished = true;
        break;
      }
      text += decoder.decode(value, { stream: true });
      if (max_chars !== undefined && text.length >= max_chars) {
        return text.slice(0, max_chars);
      }
    }
    return text + decoder.decode();
  } finally {
    signal?.removeEventListener("abort", on_abort);
    if (!finished && !signal?.aborted) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export const error_codes_of = (text: string): string => {
  const json_codes = [
    ...text.matchAll(/"(?:type|code|error_code)":\s*"?([a-z_]+|\d{1,5})\b/g),
  ].map((m) => m[1]);
  const plain_codes = [...text.matchAll(/\b([1-9]\d{3,4})\b/g)].map(
    (m) => m[1]
  );
  return [...new Set([...json_codes, ...plain_codes])].join(" ");
};

export async function http_gateway_error(
  model: string,
  res: Response,
  signal?: AbortSignal,
  confidential = false
): Promise<AiGatewayError> {
  let detail = "";
  try {
    const text = await read_response_text(
      res,
      signal,
      confidential ? 2000 : 200
    );
    const shown = confidential ? error_codes_of(text) : text;
    if (shown) detail = `: ${shown}`;
  } catch (err) {
    if (signal?.aborted) throw err;
    // ignore body read error
  }
  return new AiGatewayError(`${model} ${res.status}${detail}`, {
    status: res.status,
    retryable: is_retryable_status(res.status),
  });
}

const is_record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function unwrap_gateway_json(
  model: string,
  body: unknown,
  status?: number,
  confidential = false
): unknown {
  if (!is_record(body)) return body;
  if (body.name === "AiGatewayError" || body.success === false) {
    const errors = Array.isArray(body.errors)
      ? body.errors
      : Array.isArray(body.error)
        ? body.error
        : [];
    const detail = errors
      .map((e) => {
        if (!is_record(e)) return null;
        const code =
          typeof e.code === "number" || typeof e.code === "string"
            ? String(e.code)
            : null;
        if (confidential) return code;
        const msg = typeof e.message === "string" ? e.message : null;
        return code && msg ? `${code}: ${msg}` : (code ?? msg);
      })
      .filter(Boolean)
      .join("; ");
    const err_status =
      status !== undefined && status >= 400 ? status : undefined;
    throw new AiGatewayError(
      detail ? `${model}: ${detail}` : `${model} gateway error`,
      {
        status: err_status,
        retryable: err_status !== undefined && is_retryable_status(err_status),
      }
    );
  }
  if (body.success === true && "result" in body) return body.result;
  return body;
}

async function with_timeout<T>(
  timeout_ms: number,
  run: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timed_out = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = new DOMException("Timed out", "TimeoutError");
      controller.abort(err);
      reject(err);
    }, timeout_ms);
  });
  try {
    return await Promise.race([run(controller.signal), timed_out]);
  } finally {
    clearTimeout(timer);
  }
}

/** invokes a Workers AI model via `env.AI.run` through Cloudflare AI Gateway and returns parsed JSON */
export async function run_gateway_json(
  model: string,
  input: Record<string, unknown>,
  opts: {
    timeout_ms: number;
    runtime?: { ai: IAiBinding; gateway_id: string };
    /** sets `collectLog: false, skipCache: true` and keeps raw upstream error text
     * out of thrown messages; Unified Billing metadata, Logpush, and ZDR are
     * governed by gateway settings */
    confidential?: boolean;
  }
): Promise<unknown> {
  const runtime = opts.runtime ?? ai_runtime();
  if (!runtime) {
    throw new AiGatewayError("Cloudflare AI binding or AI_GATEWAY_ID not set");
  }
  const confidential = !!opts.confidential;
  const run_opts: IAiRunOptions = {
    gateway: {
      id: runtime.gateway_id,
      ...(confidential && { collectLog: false, skipCache: true }),
    },
    returnRawResponse: true,
  };

  return with_timeout(opts.timeout_ms, async (signal) => {
    const raw = await runtime.ai.run(model, input, { ...run_opts, signal });

    if (raw instanceof Response) {
      if (signal.aborted) {
        void raw.body?.cancel(signal.reason).catch(() => {});
        throw signal.reason;
      }
      if (!raw.ok)
        throw await http_gateway_error(model, raw, signal, confidential);
      const body = JSON.parse(await read_response_text(raw, signal));
      return unwrap_gateway_json(model, body, raw.status, confidential);
    }

    if (signal.aborted) throw signal.reason;
    return unwrap_gateway_json(model, raw, undefined, confidential);
  });
}
