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

/** Workers AI binding plus configured Cloudflare AI Gateway ID, or null outside Workers */
export function ai_runtime(): { ai: IAiBinding; gateway_id: string } | null {
  const ai = worker_bindings()?.AI;
  const gateway_id = ai_gateway.id;
  if (!ai || !gateway_id || gateway_id === "placeholder") return null;
  return { ai, gateway_id };
}

export async function http_gateway_error(
  model: string,
  res: Response
): Promise<AiGatewayError> {
  let detail = "";
  try {
    const text = await res.text();
    if (text) detail = `: ${text.slice(0, 200)}`;
  } catch {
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

  return with_timeout(opts.timeout_ms, async (signal) => {
    let response: Response | undefined;
    const cancel_body = () => {
      void response?.body?.cancel().catch(() => {});
    };
    signal.addEventListener("abort", cancel_body, { once: true });
    try {
      const raw = await runtime.ai.run(model, input, { ...run_opts, signal });

      if (raw instanceof Response) {
        response = raw;
        if (signal.aborted) {
          cancel_body();
          throw signal.reason;
        }
        if (!raw.ok) throw await http_gateway_error(model, raw);
        const body = await raw.json();
        return unwrap_gateway_json(model, body, raw.status);
      }

      if (signal.aborted) throw signal.reason;
      return unwrap_gateway_json(model, raw);
    } finally {
      signal.removeEventListener("abort", cancel_body);
    }
  });
}
