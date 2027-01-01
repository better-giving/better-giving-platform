import type { NP } from "./types";

interface Config {
  baseUrl: string;
  apiToken: string;
  /** sends each request; global `fetch` when unset */
  fetch?: (req: Request) => Promise<Response>;
}
interface Init<T extends string> {
  method?: T extends "GET" ? never : T;
  data?: T extends "GET" ? never : object;
}

const TIMEOUT_MS = 10_000;
const RATE_PROBE_USD = 100;
/**
 * the account pays out to usdc on base; nowpayments' lowercase `code` for it.
 * no endpoint reads it, so it must match the payout coin set on the account.
 * without `currency_to`, min-amount quotes the coin to itself (the bare
 * network floor), not the conversion to the payout
 */
const OUTCOME_CURRENCY = "usdcbase";

const is_positive = (x: unknown): x is number =>
  typeof x === "number" && Number.isFinite(x) && x > 0;

/**
 * a positive finite quote. nowpayments sends `estimated_amount` (and, the
 * same way, a minimum) as a plain decimal string (`100`, `0.05`) so a
 * sub-cent figure keeps its digits; a JSON number is that same quote.
 * `Number` would also read hex (`0x10`), an exponent (`1e5`), and blank or
 * padded strings, which are not a price.
 */
const DECIMAL = /^[0-9]+(?:\.[0-9]+)?$/;

const positive_number = (x: unknown): number | null => {
  const n = typeof x === "string" ? (DECIMAL.test(x) ? Number(x) : null) : x;
  return is_positive(n) ? n : null;
};

// not `status`: `report_error` keeps anything with a 4xx `status` off sentry,
// and a 4xx from nowpayments is our misconfiguration, not the donor's
export class NowpaymentsError extends Error {
  constructor(
    readonly http_status: number,
    readonly body: string,
    path: string
  ) {
    super(`nowpayments ${path} ${http_status}: ${body}`);
    this.name = "NowpaymentsError";
  }
}

/** the relay in front of nowpayments failed on its own (an unknown route, its
 * container down, nowpayments unreachable or too slow, or a 2xx body that
 * could not be read as valid JSON). it says nothing about the coin or the key,
 * and a POST may still have reached nowpayments */
export class NowpaymentsRelayError extends Error {
  constructor(
    readonly http_status: number,
    readonly body: string,
    path: string,
    options?: ErrorOptions
  ) {
    super(`nowpayments relay ${path} ${http_status}: ${body}`, options);
    this.name = "NowpaymentsRelayError";
  }
}

/** set by the relay on the answers it makes itself; nowpayments' own answers
 * pass through without it */
export const RELAY_ERROR_HEADER = "x-nowpayments-relay-error";

/** a 200 that quotes no usable minimum or rate: the pair isn't payable, not an outage */
export class NowpaymentsNotPayableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NowpaymentsNotPayableError";
  }
}

/** nowpayments won't take the coin now, so repeating the request can't help: it
 * is switched off or its pair has no quote. any other failure says nothing
 * about the coin */
export const is_coin_refusal = (err: unknown): boolean =>
  err instanceof NowpaymentsNotPayableError ||
  (err instanceof NowpaymentsError &&
    (err.http_status === 400 || err.http_status === 404));

export class Nowpayments {
  private config: Config;

  constructor(config: Config) {
    this.config = config;
  }

  private async send<R, T extends string = "GET">(
    path: string,
    init?: Init<T> & { params?: Record<string, string> }
  ): Promise<R> {
    const url = new URL(this.config.baseUrl);
    url.pathname = path;
    for (const [k, v] of Object.entries(init?.params ?? {})) {
      url.searchParams.set(k, v);
    }
    const req = new Request(url, {
      method: init?.method ?? "GET",
      body: init?.data ? JSON.stringify(init.data) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    req.headers.set("x-api-key", this.config.apiToken);
    req.headers.set("content-type", "application/json");

    const res = await (this.config.fetch ?? fetch)(req);
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      if (res.headers.has(RELAY_ERROR_HEADER)) {
        throw new NowpaymentsRelayError(res.status, body, path);
      }
      throw new NowpaymentsError(res.status, body, path);
    }
    try {
      return await res.json();
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new NowpaymentsRelayError(res.status, detail, path, { cause: err });
    }
  }

  /** the lowercase code of every coin the account can be paid in now; throws
   * unless the answer is a list of codes */
  async currencies(): Promise<string[]> {
    const path = "v1/currencies";
    const { currencies } = await this.send<NP.Currencies>(path);
    if (
      !Array.isArray(currencies) ||
      !currencies.every((x) => typeof x === "string")
    ) {
      throw new Error(`nowpayments ${path}: not a list of codes`);
    }
    return currencies;
  }

  /** usd per unit of `token_code`, fees excluded; throws unless the quote is a positive number */
  async estimate(token_code: string) {
    const path = "v1/estimate";
    // quoted from the fiat side, the direction nowpayments documents; the
    // crypto amount keeps its precision where a usd figure would round a
    // sub-cent token to 0
    const quote = await this.send<NP.Estimate>(path, {
      params: {
        amount: RATE_PROBE_USD.toString(),
        currency_from: "usd",
        currency_to: token_code,
      } satisfies NP.Estimate.Params,
    });
    const amount_from = positive_number(quote.amount_from);
    const estimated_amount = positive_number(quote.estimated_amount);
    const usdpu =
      amount_from !== null && estimated_amount !== null
        ? amount_from / estimated_amount
        : Number.NaN;
    if (
      amount_from === null ||
      estimated_amount === null ||
      !is_positive(usdpu)
    ) {
      throw new NowpaymentsNotPayableError(
        `nowpayments ${path} ${token_code}: amount_from:${quote.amount_from} estimated_amount:${quote.estimated_amount}`
      );
    }
    return { usdpu };
  }

  /** throws unless both figures are positive numbers: a NaN minimum passes every `<` check */
  async min_amount(token_code: string) {
    const path = "v1/min-amount";
    const quote = await this.send<NP.MinAmount>(path, {
      params: {
        currency_from: token_code,
        currency_to: OUTCOME_CURRENCY,
        fiat_equivalent: "usd",
      } satisfies NP.MinAmount.Params,
    });
    const min = positive_number(quote.min_amount);
    const min_usd = positive_number(quote.fiat_equivalent);
    if (min === null || min_usd === null) {
      throw new NowpaymentsNotPayableError(
        `nowpayments ${path} ${token_code}: min_amount:${quote.min_amount} fiat_equivalent:${quote.fiat_equivalent}`
      );
    }
    return { min, min_usd };
  }

  async payment_invoice(payload: NP.Payment.Request) {
    return this.send<NP.NewPayment, "POST">("v1/invoice-payment", {
      method: "POST",
      data: payload,
    });
  }

  async invoice(payload: NP.Invoice.Request) {
    return this.send<NP.Invoice, "POST">("v1/invoice", {
      method: "POST",
      data: payload,
    });
  }

  /** null when nowpayments answers 4xx: an id it doesn't know or won't show this key */
  async find_payment(payment_id: number): Promise<NP.PaymentStatus | null> {
    return this.send<NP.PaymentStatus>(`v1/payment/${payment_id}`).catch(
      (err: unknown) => {
        if (err instanceof NowpaymentsError && err.http_status < 500) {
          return null;
        }
        throw err;
      }
    );
  }
}
