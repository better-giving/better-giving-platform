import { type IFetcherBinding, worker_bindings } from "../cloudflare";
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
  /** minted for Platform-to-site connector forwarding; the answer never
   * holds it */
  connector_key?: string;
  /** Platform's OIDC client at the site's sign-in; the answer never holds it */
  platform_client?: { client_id: string; client_secret: string };
}

/** a pending member's link to join the site, from a create answer. a bearer
 * credential: never logged, kept only sealed and only until it is mailed */
export interface IInvitation {
  email: string;
  join_url: string;
  /** ISO 8601 */
  expires_at: string;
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
  /** `created` is true on a 201, false on the 200 of a repeat. `invitations`
   * are the join links this call's provisioning minted, which end the links
   * any earlier call answered for the same members; a replay of the attempt
   * answers none */
  put_tenant(
    label: string,
    body: IPutTenant,
    attempt: string
  ): Promise<{
    tenant: ITenant;
    created: boolean;
    invitations: IInvitation[];
  }>;
  /** null on 404 */
  get_tenant(label: string): Promise<ITenant | null>;
  list_tenants(page?: {
    cursor?: string;
    limit?: number;
  }): Promise<ITenantPage>;
  put_notification_address(
    label: string,
    body: { version: number; email: string | null }
  ): Promise<void>;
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
  notification_address: (version: number) => `notification-address-${version}`,
  put_tenant: (npo_id: number, attempt: string) => `site-${npo_id}-${attempt}`,
  stop_release: (release_id: string) => `stop-${release_id}`,
};

const SECRET_SHAPES = /(spk_|whsec_|bgcs_|bgc_)[A-Za-z0-9+/_=-]+/g;

/** text that may come from the far side or from a caller, with the bearer
 * token and anything shaped like a partner key, connector key, client secret,
 * or event secret removed */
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

/** `put_tenant` runs cold D1 creation, migrations, Worker upload, and site
 * provisioning synchronously inside hosting; 90 s stays well inside the 120 s
 * attempt lease */
export const PUT_TENANT_TIMEOUT_MS = 90_000;

/** placeholder origin used when calling `HostingControl` over a Service
 * Binding (`hosting-platform` routes by pathname and search only) */
export const HOSTING_CONTROL_ORIGIN = "https://hosting.internal";

export type IHostingOpts =
  | {
      binding: IFetcherBinding;
      timeout_ms?: number;
      put_timeout_ms?: number;
    }
  | {
      url: string;
      token: string;
      fetch?: typeof fetch;
      timeout_ms?: number;
      put_timeout_ms?: number;
    };

export function create_hosting_client(opts: IHostingOpts): IHostingClient {
  const is_binding = "binding" in opts;
  const base = is_binding
    ? HOSTING_CONTROL_ORIGIN
    : opts.url.replace(/\/+$/, "");
  const token = is_binding ? undefined : opts.token;
  const do_fetch: typeof fetch = is_binding
    ? (input, init) => opts.binding.fetch(input, init)
    : (opts.fetch ?? fetch);
  const timeout_ms = opts.timeout_ms ?? DEFAULT_TIMEOUT_MS;
  const put_timeout_ms =
    opts.put_timeout_ms ?? opts.timeout_ms ?? PUT_TENANT_TIMEOUT_MS;

  async function call(
    method: string,
    path: string,
    init: {
      body?: unknown;
      idempotency_key?: string;
      secret?: string;
      timeout_ms?: number;
    } = {}
  ): Promise<Response> {
    const headers: Record<string, string> = {
      accept: "application/json, application/problem+json",
    };
    if (token !== undefined) headers.authorization = `Bearer ${token}`;
    if (init.body !== undefined) headers["content-type"] = "application/json";
    if (init.idempotency_key) headers["idempotency-key"] = init.idempotency_key;
    let res: Response;
    try {
      res = await do_fetch(`${base}${path}`, {
        method,
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        redirect: "error",
        signal: AbortSignal.timeout(init.timeout_ms ?? timeout_ms),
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
    throw await problem_of(res, token, init.secret);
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
        // also pass the connector key by value so non-prefixed test or legacy
        // keys echoed in an error are scrubbed too
        secret: body.connector_key,
        timeout_ms: put_timeout_ms,
      });
      const { invitations, ...tenant } = await read<
        ITenant & { invitations?: unknown }
      >(res);
      return {
        tenant,
        created: res.status === 201,
        invitations: invitations_of(invitations, res.status),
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
    async put_notification_address(label, { version, email }) {
      const res = await call(
        "PUT",
        `/v1/tenants/${seg(label)}/notification-address`,
        {
          body: { version, email },
          idempotency_key: idempotency_key.notification_address(version),
          secret: email ?? undefined,
        }
      );
      // only an empty 200 confirms durable storage; a queued update is insufficient
      if (res.status !== 200) {
        await res.body?.cancel().catch(() => {});
        throw new HostingError({
          status: res.status,
          retryable: false,
          code: "invalid_ack",
          message: "Unexpected notification address acknowledgement",
        });
      }
      let body: string;
      try {
        body = await res.text();
      } catch (err) {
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
      if (body !== "") {
        throw new HostingError({
          status: res.status,
          retryable: false,
          code: "invalid_ack",
          message: "Unexpected notification address acknowledgement",
        });
      }
    },
    async get_release(id) {
      const res = await call_or_404("GET", `/v1/releases/${seg(id)}`);
      return res ? await read<IRelease>(res) : null;
    },
    async list_releases(limit) {
      const q = limit ? `?limit=${limit}` : "";
      const res = await call("GET", `/v1/releases${q}`);
      const body = await read<IRelease[] | { items: IRelease[] }>(res);
      return Array.isArray(body) ? body : body.items;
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

/** the create answer's `invitations` as Platform names them. none at all reads
 * as an empty list; anything else not in the contract's shape is a retryable
 * failure, as its links cannot be told apart from noise. the error names no
 * value, since each link is a credential */
function invitations_of(raw: unknown, status: number): IInvitation[] {
  if (raw === undefined) return [];
  const bad = () =>
    new HostingError({
      status,
      retryable: true,
      code: "bad_body",
      message: "hosting answered join links that are not the agreed shape",
    });
  if (!Array.isArray(raw)) throw bad();
  return raw.map((i: unknown) => {
    const { email, joinUrl, expiresAt } = (i ?? {}) as Record<string, unknown>;
    if (
      typeof email !== "string" ||
      typeof joinUrl !== "string" ||
      !joinUrl.startsWith("https://") ||
      typeof expiresAt !== "string" ||
      Number.isNaN(Date.parse(expiresAt))
    ) {
      throw bad();
    }
    return { email, join_url: joinUrl, expires_at: expiresAt };
  });
}

async function problem_of(
  res: Response,
  token?: string,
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

/** the client for the `HOSTING_CONTROL` Service Binding when bound, else the
 * legacy `HOSTING_URL` + `HOSTING_TOKEN` env pair; null when neither is set,
 * which is hosting off */
export function hosting_client(
  env: { url?: string; token?: string; binding?: IFetcherBinding } = {
    ...hosting,
    binding: worker_bindings()?.HOSTING_CONTROL,
  }
): IHostingClient | null {
  if (env.binding) return create_hosting_client({ binding: env.binding });
  const url = env.url?.trim();
  const token = env.token?.trim();
  if (!url || !token) return null;
  return create_hosting_client({ url, token });
}

/** why `hosting_client` is null: a half-set pair names the key it lacks */
export function hosting_off_reason(
  env: { url?: string; token?: string; binding?: IFetcherBinding } = {
    ...hosting,
    binding: worker_bindings()?.HOSTING_CONTROL,
  }
): string {
  if (env.binding) return "hosting is off";
  const url = !!env.url?.trim();
  const token = !!env.token?.trim();
  if (url === token) return "hosting is off";
  return `hosting is off: ${url ? "HOSTING_TOKEN" : "HOSTING_URL"} is not set`;
}
