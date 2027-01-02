export const FILTERED = "[Filtered]";

// what an error report keeps from the incoming request. everything else on a
// request through Vercel is a credential or proxy secret (`x-vercel-oidc-token`,
// `x-vercel-proxy-signature`, `x-vercel-sc-*`, `x-vercel-firewall-bypass`) or a
// session (`cookie`, `authorization`), so this is an allowlist: a header Vercel
// adds next year is filtered until someone puts it here.
const SAFE_HEADERS = new Set([
  "accept",
  "accept-language",
  "content-type",
  "content-length",
  "user-agent",
  "referer",
  "host",
  "x-vercel-id",
  "x-forwarded-proto",
]);

// a query parameter whose name has one of these words in it is a credential:
// `access_token`, `apiKey`, `x-vercel-protection-bypass`, an OAuth `code` or
// `state`. `realm` stands for Intuit's `realmId`: it names the QuickBooks
// company a nonprofit connects, so it is that nonprofit's data
const SECRET_PARAM_WORDS = new Set([
  "token",
  "secret",
  "key",
  "apikey",
  "sig",
  "signature",
  "auth",
  "authorization",
  "password",
  "session",
  "code",
  "state",
  "realm",
  "jwt",
  "otp",
  "bypass",
  "credential",
  "credentials",
]);

const is_secret_param = (name: string): boolean => {
  let decoded = name;
  try {
    decoded = decodeURIComponent(name.replace(/\+/g, " "));
  } catch {}
  return decoded
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .some((word) => SECRET_PARAM_WORDS.has(word));
};

/** `a=1&token=x` → `a=1&token=[Filtered]`, the rest byte for byte; a leading
 * `?` (how a breadcrumb's `http.query` arrives) is kept */
const scrub_query = (query: string): string => {
  const lead = query.startsWith("?") ? "?" : "";
  return (
    lead +
    query
      .slice(lead.length)
      .split("&")
      .map((pair) => {
        const name = pair.split("=", 1)[0]!;
        return is_secret_param(name) ? `${name}=${FILTERED}` : pair;
      })
      .join("&")
  );
};

/** `url` with every credential-named query parameter's value filtered */
export const scrub_url = (url: string): string => {
  const q = url.indexOf("?");
  if (q === -1) return url;
  const hash = url.indexOf("#", q);
  const end = hash === -1 ? url.length : hash;
  return `${url.slice(0, q + 1)}${scrub_query(url.slice(q + 1, end))}${url.slice(end)}`;
};

type QueryParams =
  | string
  | Record<string, string>
  | Array<[string, string]>
  | undefined;

const scrub_query_params = (params: QueryParams): QueryParams => {
  if (typeof params === "string") return scrub_query(params);
  if (Array.isArray(params)) {
    return params.map(([k, v]): [string, string] => [
      k,
      is_secret_param(k) ? FILTERED : v,
    ]);
  }
  if (params && typeof params === "object") {
    return Object.fromEntries(
      Object.entries(params).map(([k, v]) => [
        k,
        is_secret_param(k) ? FILTERED : v,
      ])
    );
  }
  return params;
};

const scrub_headers = (
  headers: Record<string, string>
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(headers).map(([k, v]) => {
      const name = k.toLowerCase();
      if (!SAFE_HEADERS.has(name)) return [k, FILTERED];
      // the previous page's full url, query string included
      return [k, name === "referer" ? scrub_url(v) : v];
    })
  );

type RequestData = {
  url?: string;
  query_string?: QueryParams;
  headers?: Record<string, string>;
  cookies?: Record<string, string>;
  env?: Record<string, string>;
  data?: unknown;
};

type Breadcrumb = { data?: Record<string, unknown> };

// outgoing fetch breadcrumbs carry the query string in `http.query` (Node http
// integration) or inline on `url` (Workers/browser fetch integration), and an
// API key can ride there (finnhub's `?token=`)
const scrub_breadcrumb = <B extends Breadcrumb>(crumb: B): B => {
  const { data } = crumb;
  if (!data) return crumb;
  const query = data["http.query"];
  const url = data.url;
  const next_query = typeof query === "string" ? scrub_query(query) : query;
  const next_url = typeof url === "string" ? scrub_url(url) : url;
  if (next_query === query && next_url === url) return crumb;
  return {
    ...crumb,
    data: {
      ...data,
      ...(typeof query === "string" ? { "http.query": next_query } : {}),
      ...(typeof url === "string" ? { url: next_url } : {}),
    },
  };
};

/** a copy of `event` in which only allowlisted header values survive, every
 * cookie value is filtered, `env` and the request body are gone, and every
 * credential-named query parameter is filtered in the request url, its query
 * string, the referer and outgoing request breadcrumbs. the original event is
 * not mutated. */
export function scrub_event<
  T extends { request?: RequestData; breadcrumbs?: Breadcrumb[] },
>(event: T): T {
  const out = { ...event };
  if (event.breadcrumbs)
    out.breadcrumbs = event.breadcrumbs.map(scrub_breadcrumb);
  if (!event.request) return out;
  const { env: _env, data: _data, ...request } = event.request;
  if (request.headers) request.headers = scrub_headers(request.headers);
  if (request.cookies) {
    request.cookies = Object.fromEntries(
      Object.keys(request.cookies).map((k) => [k, FILTERED])
    );
  }
  if (typeof request.url === "string") request.url = scrub_url(request.url);
  if (request.query_string !== undefined) {
    request.query_string = scrub_query_params(request.query_string);
  }
  out.request = request;
  return out;
}
