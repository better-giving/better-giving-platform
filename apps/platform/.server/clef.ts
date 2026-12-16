import { report_degraded } from "#/errors/report";
import { ai_runtime, run_gateway_json } from "./cloudflare-ai";
import { ai_gateway } from "./env";

/**
 * Cloudflare Workers AI decision model replacing Jev, routed through
 * Cloudflare AI Gateway via `env.AI.run`.
 */
export const CLEF_MODEL = "@cf/cloudflare/clef-2";
export const CLEF_MODEL_INPUT = "clef-2";
const TIMEOUT_MS = 800;

export interface IClefChoice<K extends string> {
  instructions: string;
  /** option name -> what it means */
  criteria: Record<K, string>;
}

/** optional CLI-only REST credentials for `jobs/layout-review.ts` outside workerd */
function rest_credentials(): { account_id: string; api_token: string } | null {
  if (typeof window !== "undefined" || process.env.VITEST) return null;
  const account_id = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const api_token = process.env.CLOUDFLARE_API_TOKEN?.trim();
  if (
    !account_id ||
    !api_token ||
    account_id === "placeholder" ||
    api_token === "placeholder"
  ) {
    return null;
  }
  return { account_id, api_token };
}

/** whether `clef_choice` has a runtime transport configured in this process */
export const clef_configured = (): boolean =>
  ai_runtime() !== null || (!!ai_gateway.id && rest_credentials() !== null);

async function run_clef_rest(
  payload: Record<string, unknown>,
  creds: { account_id: string; api_token: string },
  gateway_id: string,
  timeout_ms: number
): Promise<unknown> {
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(creds.account_id)}/ai/run/${CLEF_MODEL}`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${creds.api_token}`,
      "cf-aig-gateway-id": gateway_id,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeout_ms),
  });
  if (!res.ok) throw new Error(`clef ${res.status}`);
  const body = (await res.json()) as { success?: boolean; result?: unknown };
  if (body?.success === false) throw new Error("clef gateway error");
  return body?.success === true && "result" in body ? body.result : body;
}

/**
 * asks Clef 2 one choice question about `state`. resolves to the picked
 * option, or null when unbound, on timeout, on error, or on an answer outside
 * `criteria` — every caller has its own fallback, so this never throws.
 */
export async function clef_choice<K extends string>(
  state: string | Record<string, unknown>,
  question: IClefChoice<K>,
  timeout_ms = TIMEOUT_MS
): Promise<K | null> {
  const runtime = ai_runtime();
  const creds = runtime ? null : rest_credentials();
  const gateway_id = runtime?.gateway_id ?? ai_gateway.id;
  if (!runtime && (!creds || !gateway_id)) return null;

  const payload = {
    model: CLEF_MODEL_INPUT,
    state,
    questions: { q: { type: "choice", ...question } },
  };

  try {
    const body = (
      runtime
        ? await run_gateway_json(CLEF_MODEL, payload, { timeout_ms, runtime })
        : await run_clef_rest(payload, creds!, gateway_id!, timeout_ms)
    ) as { answers?: { q?: { choice?: unknown } } } | null;

    const choice = body?.answers?.q?.choice;
    if (
      typeof choice === "string" &&
      Object.hasOwn(question.criteria, choice)
    ) {
      return choice as K;
    }
    throw new Error(`clef answered outside criteria: ${String(choice)}`);
  } catch (err) {
    report_degraded(err, { model: CLEF_MODEL });
    return null;
  }
}
