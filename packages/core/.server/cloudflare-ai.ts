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
  /** error code/type safe to log without upstream prose */
  readonly safe_code?: string;

  constructor(
    message: string,
    opts?: {
      status?: number;
      retryable?: boolean;
      safe_code?: string;
      cause?: unknown;
    }
  ) {
    super(message, { cause: opts?.cause });
    this.name = "AiGatewayError";
    this.status = opts?.status;
    this.retryable = opts?.retryable ?? false;
    this.safe_code = opts?.safe_code;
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
    ...text.matchAll(
      /"(?:type|code|error_code)":\s*(?:"([a-z_]+|\d{1,5})"|(\d{1,5})(?=[\s,}]|$))/g
    ),
  ].map((m) => m[1] ?? m[2]);
  const leading = text.match(
    /^\s*(?:AiGatewayError:\s*)?([1-9]\d{3})\s*:/
  )?.[1];
  return [...new Set([...json_codes, ...(leading ? [leading] : [])])].join(" ");
};

export async function http_gateway_error(
  model: string,
  res: Response,
  signal?: AbortSignal,
  confidential = false
): Promise<AiGatewayError> {
  let detail = "";
  let safe_code: string | undefined;
  try {
    const text = await read_response_text(
      res,
      signal,
      confidential ? 2000 : 200
    );
    const codes = error_codes_of(text);
    if (codes) safe_code = codes;
    const shown = confidential ? codes : text;
    if (shown) detail = `: ${shown}`;
  } catch (err) {
    if (signal?.aborted) throw err;
    // ignore body read error
  }
  return new AiGatewayError(`${model} ${res.status}${detail}`, {
    status: res.status,
    retryable: is_retryable_status(res.status),
    safe_code,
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
    const safe_codes: string[] = [];
    const detail = errors
      .map((e) => {
        if (!is_record(e)) return null;
        const raw_code =
          typeof e.code === "number" || typeof e.code === "string"
            ? String(e.code)
            : null;
        const code =
          raw_code && /^([a-z_]+|\d{1,5})$/.test(raw_code) ? raw_code : null;
        if (code) safe_codes.push(code);
        if (confidential) return code;
        const msg = typeof e.message === "string" ? e.message : null;
        return code && msg ? `${code}: ${msg}` : (code ?? msg);
      })
      .filter(Boolean)
      .join("; ");
    const err_status =
      status !== undefined && status >= 400 ? status : undefined;
    const safe_code =
      safe_codes.length > 0 ? safe_codes.join(" ") : "gateway_error";
    throw new AiGatewayError(
      detail ? `${model}: ${detail}` : `${model} gateway error`,
      {
        status: err_status,
        retryable: err_status !== undefined && is_retryable_status(err_status),
        safe_code,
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
    throw new AiGatewayError("Cloudflare AI binding or AI_GATEWAY_ID not set", {
      safe_code: "no_gateway",
    });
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
      const raw_text = await read_response_text(raw, signal);
      let body: unknown;
      try {
        body = JSON.parse(raw_text);
      } catch (err) {
        if (confidential) {
          throw new AiGatewayError(`${model} invalid JSON response`, {
            safe_code: "invalid_json",
          });
        }
        throw err;
      }
      return unwrap_gateway_json(model, body, raw.status, confidential);
    }

    if (signal.aborted) throw signal.reason;
    return unwrap_gateway_json(model, raw, undefined, confidential);
  });
}
