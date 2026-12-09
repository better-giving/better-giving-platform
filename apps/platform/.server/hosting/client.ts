import { hosting } from "../env";

export type TenantState = "creating" | "live" | "paused" | "failed";

export interface ITenant {
  label: string;
  host: string;
  npo_id: number;
  state: TenantState;
  version: string | null;
  migration: string | null;
  release_id: string | null;
  error: { code: string; message: string } | null;
  created_at: string;
  updated_at: string;
}

export interface IPutTenant {
  npo_id: number;
  org: {
    name: string;
    ein: string | null;
    website: string | null;
    country: string | null;
    address: {
      street: string | null;
      city: string | null;
      state: string | null;
      postal_code: string | null;
    };
    notify_email: string;
  };
  members: Array<{ email: string; money: boolean }>;
  /** only on a call that minted one; the answer never holds it */
  partner_key?: string;
  /** minted beside `partner_key` and sent only with it; the answer never
   * holds it */
  connector_key?: string;
  /** Platform's client at the site's sign-in, minted beside
   * `partner_key` and sent only with it; the answer never holds it */
  platform_client?: { client_id: string; client_secret: string };
}

export interface IPutEvents {
  npo_id: number;
  url: string;
  secret: string;
}

export interface IRelease {
  id: string;
  version: string;
  state: "staged" | "running" | "stopped" | "completed" | "failed";
  total: number;
  done: number;
  failed: number;
  started_at: string | null;
  stopped_at: string | null;
}

export interface ITenantPage {
  items: ITenant[];
  next_cursor: string | null;
}

export interface IHostingClient {
  /** `created` is true on a 201, false on the 200 of a repeat */
  put_tenant(
    label: string,
    body: IPutTenant,
    attempt: string
  ): Promise<{ tenant: ITenant; created: boolean }>;
  /** null on 404 */
  get_tenant(label: string): Promise<ITenant | null>;
  list_tenants(page?: {
    cursor?: string;
    limit?: number;
  }): Promise<ITenantPage>;
  put_events(label: string, body: IPutEvents, attempt: string): Promise<void>;
  /** null on 404 */
  get_release(id: string): Promise<IRelease | null>;
  list_releases(limit?: number): Promise<IRelease[]>;
  stop_release(id: string): Promise<IRelease>;
}

/** thrown by every call that reaches hosting and does not succeed.
 * `retryable` is the contract's split: 5xx, 429 and a timeout are tried again
 * later by the caller; any other 4xx is final for that request */
export class HostingError extends Error {
  readonly status: number | null;
  readonly retryable: boolean;
  readonly code: string;
  constructor(args: {
    status: number | null;
    retryable: boolean;
    code: string;
    message: string;
  }) {
    super(args.message);
    this.name = "HostingError";
    this.status = args.status;
    this.retryable = args.retryable;
    this.code = args.code;
  }
}

/** hosting's url or token is not set */
export class HostingOffError extends Error {
  constructor() {
    super("hosting is off");
    this.name = "HostingOffError";
  }
}

/** the idempotency-key header of each keyed call; the fake builds its keys
 * here too, so a test asserting a key holds the client to it */
export const idempotency_key = {
  put_tenant: (npo_id: number, attempt: string) => `site-${npo_id}-${attempt}`,
  put_events: (npo_id: number, attempt: string) =>
    `events-${npo_id}-${attempt}`,
  stop_release: (release_id: string) => `stop-${release_id}`,
};

const SECRET_SHAPES = /(spk_|whsec_|bgcs_)[A-Za-z0-9+/_=-]+/g;

/** text that may come from the far side or from a caller, with the bearer
 * token and anything shaped like a partner key or event secret removed */
export function scrub(
  text: string,
  ...tokens: Array<string | undefined>
): string {
  let out = text.replace(SECRET_SHAPES, "[redacted]");
  for (const token of tokens) {
    if (token) out = out.split(token).join("[redacted]");
  }
  return out.slice(0, 500);
}

export const DEFAULT_TIMEOUT_MS = 15_000;

export interface IHostingOpts {
  url: string;
  token: string;
  fetch?: typeof fetch;
  timeout_ms?: number;
}

export function create_hosting_client(opts: IHostingOpts): IHostingClient {
  const base = opts.url.replace(/\/+$/, "");
  const do_fetch = opts.fetch ?? fetch;
  const timeout_ms = opts.timeout_ms ?? DEFAULT_TIMEOUT_MS;

  async function call(
    method: string,
    path: string,
    init: { body?: unknown; idempotency_key?: string; secret?: string } = {}
  ): Promise<Response> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${opts.token}`,
      accept: "application/json, application/problem+json",
    };
    if (init.body !== undefined) headers["content-type"] = "application/json";
    if (init.idempotency_key) headers["idempotency-key"] = init.idempotency_key;
    let res: Response;
    try {
      res = await do_fetch(`${base}${path}`, {
        method,
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        redirect: "error",
        signal: AbortSignal.timeout(timeout_ms),
      });
    } catch (err) {
      // the cause can carry the url or headers; only its kind is kept
      const timed_out = err instanceof Error && err.name === "TimeoutError";
      throw new HostingError({
        status: null,
        retryable: true,
        code: timed_out ? "timeout" : "unreachable",
        message: timed_out
          ? "hosting did not answer in time"
          : "hosting could not be reached",
      });
    }
    if (res.ok) return res;
    throw await problem_of(res, opts.token, init.secret);
  }

  /** a 404 is an answer the caller reads, any other failure throws */
  async function call_or_404(
    ...args: Parameters<typeof call>
  ): Promise<Response | null> {
    try {
      return await call(...args);
    } catch (err) {
      if (err instanceof HostingError && err.status === 404) return null;
      throw err;
    }
  }

  const seg = encodeURIComponent;

  return {
    async put_tenant(label, body, attempt) {
      const res = await call("PUT", `/v1/tenants/${seg(label)}`, {
        body,
        idempotency_key: idempotency_key.put_tenant(body.npo_id, attempt),
        // the connector key has no prefix to recognise: an error that echoes
        // the request is cleaned of it by value
        secret: body.connector_key,
      });
      return {
        tenant: await read<ITenant>(res),
        created: res.status === 201,
      };
    },
    async get_tenant(label) {
      const res = await call_or_404("GET", `/v1/tenants/${seg(label)}`);
      return res ? await read<ITenant>(res) : null;
    },
    async list_tenants(page = {}) {
      const q = new URLSearchParams();
      if (page.cursor) q.set("cursor", page.cursor);
      if (page.limit) q.set("limit", String(page.limit));
      const res = await call("GET", `/v1/tenants?${q}`);
      return await read<ITenantPage>(res);
    },
    async put_events(label, body, attempt) {
      const res = await call("PUT", `/v1/tenants/${seg(label)}/events`, {
        body: { url: body.url, secret: body.secret },
        idempotency_key: idempotency_key.put_events(body.npo_id, attempt),
      });
      // unread, the body holds its connection until GC. the put has
      // succeeded, so a body that errors mid-stream is no failure of it
      await res.body?.cancel().catch(() => {});
    },
    async get_release(id) {
      const res = await call_or_404("GET", `/v1/releases/${seg(id)}`);
      return res ? await read<IRelease>(res) : null;
    },
    async list_releases(limit) {
      const q = limit ? `?limit=${limit}` : "";
      const res = await call("GET", `/v1/releases${q}`);
      return await read<IRelease[]>(res);
    },
    async stop_release(id) {
      const res = await call("POST", `/v1/releases/${seg(id)}/stop`, {
        idempotency_key: idempotency_key.stop_release(id),
      });
      return await read<IRelease>(res);
    },
  };
}

/** a success body that is not JSON (a gateway's html page) is a retryable
 * failure, not a raw parser error */
async function read<T>(res: Response): Promise<T> {
  try {
    return (await res.json()) as T;
  } catch {
    throw new HostingError({
      status: res.status,
      retryable: true,
      code: "bad_body",
      message: "hosting answered with a body that is not JSON",
    });
  }
}

async function problem_of(
  res: Response,
  token: string,
  secret?: string
): Promise<HostingError> {
  const retryable = res.status >= 500 || res.status === 429;
  let title = "";
  let detail = "";
  let type = "";
  try {
    const p = (await res.json()) as Record<string, unknown>;
    title = typeof p.title === "string" ? p.title : "";
    detail = typeof p.detail === "string" ? p.detail : "";
    type = typeof p.type === "string" ? p.type : "";
  } catch {
    // an answer that is not problem+json still has a status
  }
  const text = [title, detail].filter(Boolean).join(": ");
  return new HostingError({
    status: res.status,
    retryable,
    code: scrub(type || `http_${res.status}`, token, secret),
    message: scrub(text || `hosting answered ${res.status}`, token, secret),
  });
}

/** the client for the environment's hosting url and token; null when either
 * is unset or blank, which is hosting off */
export function hosting_client(
  env: { url?: string; token?: string } = hosting
): IHostingClient | null {
  const url = env.url?.trim();
  const token = env.token?.trim();
  if (!url || !token) return null;
  return create_hosting_client({ url, token });
}

/** why `hosting_client` is null: a half-set pair names the key it lacks */
export function hosting_off_reason(
  env: { url?: string; token?: string } = hosting
): string {
  const url = !!env.url?.trim();
  const token = !!env.token?.trim();
  if (url === token) return "hosting is off";
  return `hosting is off: ${url ? "HOSTING_TOKEN" : "HOSTING_URL"} is not set`;
}
