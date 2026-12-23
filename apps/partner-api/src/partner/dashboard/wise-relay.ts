import { report_degraded, report_error } from "@/errors/report";
import { wise } from "$/env";
import { type FieldError, problem, provider_error } from "$/partner/problem";

// the few wise calls the partner banking routes make, under our own token.
// each one is a fixed path: nothing a caller sends becomes part of a url
// except a quote id, and that only once it matches `QUOTE_ID`.

/** bounds every call: a hung one otherwise holds its caller until the
 * function is killed */
const TIMEOUT_MS = 30_000;

/** wise quote ids are uuids; this is looser on purpose, and still never a
 * path separator or a query */
export const QUOTE_ID = /^[\w-]{1,64}$/;

export type Relayed<T> =
  | { ok: true; data: T }
  | { ok: false; response: Response };

interface IWiseError {
  code?: unknown;
  path?: unknown;
  message?: unknown;
}

/** the field errors wise named, as the partner problem carries them */
const field_errors = (body: unknown): FieldError[] => {
  const errs = (body as { errors?: unknown } | null)?.errors;
  if (!Array.isArray(errs)) return [];
  return errs.flatMap((e: IWiseError) =>
    typeof e?.message === "string"
      ? [{ path: typeof e.path === "string" ? e.path : "", message: e.message }]
      : []
  );
};

const UNREACHABLE =
  "Wise, our bank-details provider, could not complete this request. Retry later.";

async function call<T>(
  op: string,
  path: string,
  init: {
    method?: "GET" | "POST";
    body?: unknown;
    minor_version?: boolean;
  } = {}
): Promise<Relayed<T>> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${wise.api_token}`,
  };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (init.minor_version) headers["accept-minor-version"] = "1";

  let res: Response;
  try {
    res = await fetch(`${wise.api_url}/${path}`, {
      method: init.method ?? "GET",
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    report_degraded(err, { wise_op: op });
    return { ok: false, response: provider_error(502, UNREACHABLE) };
  }

  const body: unknown = await res.json().catch(() => undefined);
  if (res.ok) {
    if (body !== undefined) return { ok: true, data: body as T };
    report_degraded(new Error(`wise ${op}: unreadable body`), { wise_op: op });
    return { ok: false, response: provider_error(502, UNREACHABLE) };
  }

  // our token or our profile, not the caller's request: a bug of ours to fix
  if (res.status === 401 || res.status === 403) {
    report_error(new Error(`wise ${op}: ${res.status}`), { wise_op: op });
    return { ok: false, response: provider_error(502, UNREACHABLE) };
  }
  if (res.status === 429 || res.status >= 500) {
    report_degraded(new Error(`wise ${op}: ${res.status}`), { wise_op: op });
    return { ok: false, response: provider_error(502, UNREACHABLE) };
  }
  // any other 4xx is wise refusing what the caller sent
  const errors = field_errors(body);
  return {
    ok: false,
    response: problem("unprocessable", {
      detail:
        res.status === 422
          ? "These bank details weren't accepted. Fix the listed fields and try again."
          : "This request wasn't accepted. Check the currency and bank details, then try again.",
      errors,
    }),
  };
}

const profile = () => Number(wise.profile_id);

export const wise_currencies = () =>
  call<unknown[]>("currencies", "v1/currencies");

/** a quote is what wise keys a corridor's account fields to */
export const wise_quote = (target_currency: string, source_amount: number) =>
  call<{ id: string }>("quote", `v3/profiles/${profile()}/quotes`, {
    method: "POST",
    body: {
      sourceCurrency: "USD",
      targetCurrency: target_currency,
      sourceAmount: source_amount,
    },
  });

export interface IRecipientInput {
  type: string;
  account_holder_name: string;
  currency: string;
  details: Record<string, unknown>;
}

/** the recipient as wise takes it: never the customer's own account, always
 * on the platform profile */
const recipient_body = (r: IRecipientInput) => ({
  accountHolderName: r.account_holder_name,
  currency: r.currency,
  ownedByCustomer: false,
  profile: profile(),
  type: r.type,
  details: r.details,
});

/** the account fields a quote's corridor asks for; with a recipient, the
 * fields its answers so far open up */
export const wise_requirements = (
  quote_id: string,
  recipient?: IRecipientInput
) =>
  call<unknown[]>(
    recipient ? "requirements_refresh" : "requirements",
    `v1/quotes/${encodeURIComponent(quote_id)}/account-requirements`,
    recipient
      ? { method: "POST", body: recipient_body(recipient), minor_version: true }
      : { minor_version: true }
  );

export interface IWiseRecipient {
  id: number;
  currency: string;
  details?: { accountNumber?: string };
}

export const wise_create_recipient = (r: IRecipientInput) =>
  call<IWiseRecipient>("create_recipient", "v1/accounts", {
    method: "POST",
    body: recipient_body(r),
  });
