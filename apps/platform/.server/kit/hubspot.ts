import { hubspot as hubspot_env } from "../env";

const BASE_URL = "https://api.hubapi.com";

const TIMEOUT_MS = 15_000;

/** a non-2xx answer from hubspot. `code` is the http status. only hubspot's
 * error `category` is kept: its `message` repeats the rejected email, name or
 * phone, which must not reach error reports. */
export class HubspotError extends Error {
  readonly code: number;
  readonly category?: string;
  constructor(method: string, path: string, code: number, category?: string) {
    super(
      `hubspot ${method} ${path} failed: HTTP ${code}${category ? ` ${category}` : ""}`
    );
    this.name = "HubspotError";
    this.code = code;
    this.category = category;
  }
}

const category_of = async (res: Response) => {
  try {
    const { category } = (await res.json()) as { category?: unknown };
    return typeof category === "string" ? category : undefined;
  } catch {
    return undefined;
  }
};

export interface IHubspotObject {
  id: string;
  properties?: Record<string, string | null>;
}

interface ISearchBody {
  query?: string;
  limit: number;
  after: string;
  filterGroups: {
    filters: { propertyName: string; operator: "EQ"; value: string }[];
  }[];
  sorts: string[];
  properties: string[];
}

/** one call to hubspot's REST api with the private app token, over the global
 * `fetch` — `@hubspot/api-client` rides node-fetch, which the workers
 * `node:http` shim breaks. a non-2xx answer throws {@link HubspotError}. */
export async function hubspot_request(
  method: "GET" | "POST" | "PATCH",
  path: string,
  body?: unknown
): Promise<Response> {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${hubspot_env.access_token}`,
      "content-type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new HubspotError(method, path, res.status, await category_of(res));
  }
  return res;
}

type TObject = "contacts" | "companies" | "deals";

export const hubspot_search = async (
  object: TObject,
  search: Partial<ISearchBody>
): Promise<IHubspotObject | undefined> => {
  const body: ISearchBody = {
    limit: 1,
    after: "0",
    filterGroups: [],
    sorts: [],
    properties: [],
    ...search,
  };
  const res = await hubspot_request(
    "POST",
    `/crm/v3/objects/${object}/search`,
    body
  );
  const { results } = (await res.json()) as { results: IHubspotObject[] };
  return results.at(0);
};

export const hubspot_create = async (
  object: TObject,
  properties: Record<string, string>
): Promise<IHubspotObject> => {
  const res = await hubspot_request("POST", `/crm/v3/objects/${object}`, {
    properties,
  });
  return (await res.json()) as IHubspotObject;
};

export const hubspot_update = async (
  object: TObject,
  id: string,
  properties: Record<string, string>
): Promise<IHubspotObject> => {
  const res = await hubspot_request(
    "PATCH",
    `/crm/v3/objects/${object}/${encodeURIComponent(id)}`,
    { properties }
  );
  return (await res.json()) as IHubspotObject;
};

/** a hubspot form submission. the forms host (`api.hsforms.com`, not the crm
 * host) takes it unauthenticated, so no token is sent. */
export const hubspot_form_submit = async (
  portal_id: string | undefined,
  form_id: string | undefined,
  fields: { name: string; value: string }[]
) => {
  const { forms_api } = hubspot_env;
  if (!forms_api) throw new Error("HUBSPOT_FORMS_API is not set");
  const path = `/submissions/v3/integration/submit/${portal_id}/${form_id}`;
  const res = await fetch(`${forms_api}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ fields }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new HubspotError("POST", path, res.status, await category_of(res));
  }
};

/**
 * a crm call a queued job makes. when `HUBSPOT_OPTIONAL=on`, a missing token,
 * or one hubspot answers 401, resolves `null` with a warning, so a deployment
 * without a crm credential can't fail the job; otherwise every throw stands.
 */
export async function crm<T>(label: string, call: () => Promise<T>) {
  if (!hubspot_env.optional) return call();
  if (!hubspot_env.access_token) return skipped(label, "no access token");
  try {
    return await call();
  } catch (err) {
    if ((err as { code?: unknown } | null)?.code === 401) {
      return skipped(label, "access token refused");
    }
    throw err;
  }
}

function skipped(label: string, reason: string): null {
  console.warn(`hubspot ${label} skipped (${reason})`);
  return null;
}
