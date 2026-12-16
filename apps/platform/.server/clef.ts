import { report_degraded } from "#/errors/report";
import {
  AiGatewayError,
  ai_runtime,
  run_gateway_json,
  unwrap_gateway_json,
} from "./cloudflare-ai";
import { ai_gateway } from "./env";

/**
 * Cloudflare Workers AI decision model (`@cf/cloudflare/clef-2`), routed
 * through Cloudflare AI Gateway via `env.AI.run`.
 */
export const CLEF_MODEL = "@cf/cloudflare/clef-2";
export const CLEF_MODEL_INPUT = "clef-2";
// uncached Workers AI calls through Cloudflare AI Gateway need headroom for the
// Worker-to-Gateway round-trip on top of inference time; 2000 ms avoids false
// threshold fallbacks on cold shapes while still bounding page render latency
const TIMEOUT_MS = 2000;

export interface IClefChoice<K extends string = string> {
  instructions: string;
  /** option name -> what it means */
  criteria: Record<K, string>;
}

export interface IClefChoiceAnswer<K extends string = string> {
  choice: K;
  probabilities: Partial<Record<K, number>>;
  confidence?: number;
}

type TChoiceKey<T> = T extends IClefChoice<infer K> ? K : never;

export type TClefAnswers<Q extends Record<string, IClefChoice<string>>> = {
  [P in keyof Q]: IClefChoiceAnswer<TChoiceKey<Q[P]>>;
};

const is_record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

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

/** whether Clef has a runtime transport configured in this process */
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
  if (!res.ok) {
    let detail = "";
    try {
      const text = await res.text();
      if (text) detail = `: ${text.slice(0, 200)}`;
    } catch {
      // ignore body read error
    }
    throw new AiGatewayError(`${CLEF_MODEL} ${res.status}${detail}`, {
      status: res.status,
    });
  }
  const body = await res.json();
  return unwrap_gateway_json(CLEF_MODEL, body, res.status);
}

function parse_choice_answer<K extends string>(
  key: string,
  question: IClefChoice<K>,
  raw: unknown
): IClefChoiceAnswer<K> {
  const entry = is_record(raw) ? raw : null;
  const choice = entry?.choice;
  if (typeof choice !== "string" || !Object.hasOwn(question.criteria, choice)) {
    throw new Error(
      `clef answered outside criteria for ${key}: ${String(choice)}`
    );
  }

  const probabilities: Partial<Record<K, number>> = {};
  if (is_record(entry?.probabilities)) {
    for (const [opt, prob] of Object.entries(entry.probabilities)) {
      if (
        Object.hasOwn(question.criteria, opt) &&
        typeof prob === "number" &&
        Number.isFinite(prob)
      ) {
        probabilities[opt as K] = prob;
      }
    }
  }

  const confidence =
    typeof entry?.confidence === "number" && Number.isFinite(entry.confidence)
      ? entry.confidence
      : undefined;

  return {
    choice: choice as K,
    probabilities,
    ...(confidence !== undefined ? { confidence } : {}),
  };
}

/**
 * asks Clef 2 one or more choice questions about `state` in a single forward
 * pass. resolves to the validated answers map, or null when unbound, on
 * timeout, on error, or on an answer outside `criteria` — every caller has its
 * own fallback, so this never throws.
 */
export async function clef_choices<
  Q extends Record<string, IClefChoice<string>>,
>(
  state: string | Record<string, unknown>,
  questions: Q,
  timeout_ms = TIMEOUT_MS
): Promise<TClefAnswers<Q> | null> {
  const runtime = ai_runtime();
  const creds = runtime ? null : rest_credentials();
  const gateway_id = runtime?.gateway_id ?? ai_gateway.id;
  if (!runtime && (!creds || !gateway_id)) return null;

  const payload = {
    model: CLEF_MODEL_INPUT,
    state,
    questions: Object.fromEntries(
      Object.entries(questions).map(([key, question]) => [
        key,
        { type: "choice", ...question },
      ])
    ),
  };

  try {
    const body = (
      runtime
        ? await run_gateway_json(CLEF_MODEL, payload, { timeout_ms, runtime })
        : await run_clef_rest(payload, creds!, gateway_id!, timeout_ms)
    ) as { answers?: Record<string, unknown> } | null;

    const raw_answers = is_record(body?.answers) ? body.answers : null;
    if (!raw_answers) throw new Error("clef returned no answers");

    const parsed: Record<string, IClefChoiceAnswer<string>> = {};
    for (const [key, question] of Object.entries(questions)) {
      parsed[key] = parse_choice_answer(key, question, raw_answers[key]);
    }
    return parsed as TClefAnswers<Q>;
  } catch (err) {
    report_degraded(err, { model: CLEF_MODEL });
    return null;
  }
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
  const answers = await clef_choices(state, { q: question }, timeout_ms);
  return answers ? answers.q.choice : null;
}
