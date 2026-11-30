import {
  type CancelSubscriptionRequest,
  type Capture,
  type CaptureOrderResponse,
  type CreateOrderRequest,
  type CreateOrderResponse,
  type CreatePlanRequest,
  type CreatePlanResponse,
  type CreateProductRequest,
  type CreateProductResponse,
  type CreateSubscriptionRequest,
  type CreateSubscriptionResponse,
  cancel_subscription_path,
  capture_order_path,
  create_order_path,
  create_plan_path,
  create_product_path,
  create_subscription_path,
  deactivate_plan_path,
  type GetOrderResponse,
  type GetPlanResponse,
  type GetPlansParams,
  type GetPlansResponse,
  type GetSubscriptionResponse,
  get_capture_path,
  get_order_path,
  get_plan_path,
  get_plans_path,
  get_sale_path,
  get_subscription_path,
  type IAccessTokenRes,
  type ISdkConfig,
  oauth_token_path,
  type Sale,
} from "./interfaces.js";

/**
 * a non-2xx from paypal. `http_status` rather than `status`: platform's error
 * reporter reads a 4xx `status` as a user error and keeps it out of sentry
 */
export class PayPalApiError extends Error {
  override name = "PayPalApiError";
  constructor(
    readonly op: string,
    readonly http_status: number,
    readonly body: string
  ) {
    super(`Failed to ${op}: ${http_status} ${body}`);
  }

  static async from(op: string, res: Response): Promise<PayPalApiError> {
    return new PayPalApiError(op, res.status, await res.text());
  }
}

/**
 * bounds every call: a hung one otherwise holds its caller until the function
 * is killed. a timed-out call that carried a `PayPal-Request-Id` is safe to
 * retry under the same one within the API's key window — orders: 6 h,
 * subscriptions: 72 h. past it the key is forgotten and the call runs again,
 * so a late retry is safe only where its caller re-reads state first —
 * platform's fallback capture captures only an APPROVED order and takes
 * ORDER_ALREADY_CAPTURED as done
 */
const TIMEOUT_MS = 30_000;

export class PayPalSDK {
  private config: ISdkConfig;
  private access_token?: string;
  private token_expiry?: number;

  constructor(config: ISdkConfig) {
    this.config = config;
  }

  private fetch(url: string, init: RequestInit): Promise<Response> {
    return globalThis.fetch(url, {
      ...init,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  }

  /**
   * get access token using client credentials
   */
  private async get_access_token(): Promise<string> {
    // return cached token if still valid
    if (
      this.access_token &&
      this.token_expiry &&
      Date.now() < this.token_expiry
    ) {
      return this.access_token;
    }

    const auth = Buffer.from(
      `${this.config.client_id}:${this.config.client_secret}`
    ).toString("base64");

    const response = await this.fetch(
      `${this.config.api_url}${oauth_token_path}`,
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${auth}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: "grant_type=client_credentials",
      }
    );

    if (!response.ok)
      throw await PayPalApiError.from("get access token", response);

    const data = (await response.json()) as IAccessTokenRes;
    this.access_token = data.access_token;
    // set expiry with 60 second buffer
    this.token_expiry = Date.now() + (data.expires_in - 60) * 1000;

    return this.access_token;
  }

  /**
   * create an order
   *
   * pass request_id to make creation idempotent: on a retry after a timeout,
   * paypal returns the original order instead of creating a duplicate.
   */
  async create_order(
    order_data: CreateOrderRequest,
    request_id?: string
  ): Promise<CreateOrderResponse> {
    const token = await this.get_access_token();

    const response = await this.fetch(
      `${this.config.api_url}${create_order_path}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          ...(request_id && { "PayPal-Request-Id": request_id }),
        },
        body: JSON.stringify(order_data),
      }
    );

    if (!response.ok) throw await PayPalApiError.from("create order", response);

    return (await response.json()) as CreateOrderResponse;
  }

  /**
   * get an order by ID
   */
  async get_order(order_id: string): Promise<GetOrderResponse> {
    const token = await this.get_access_token();

    const path = get_order_path.replace("{id}", order_id);
    const response = await this.fetch(`${this.config.api_url}${path}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
    });

    if (!response.ok) throw await PayPalApiError.from("get order", response);

    return (await response.json()) as GetOrderResponse;
  }

  /**
   * capture an order by ID
   *
   * pass request_id to make the capture idempotent: on a retry after a
   * timeout, paypal returns the original capture instead of a duplicate.
   */
  async capture_order(
    order_id: string,
    request_id?: string
  ): Promise<CaptureOrderResponse> {
    const token = await this.get_access_token();

    const path = capture_order_path.replace("{id}", order_id);
    const response = await this.fetch(`${this.config.api_url}${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Prefer: "return=representation",
        ...(request_id && { "PayPal-Request-Id": request_id }),
      },
    });

    if (!response.ok)
      throw await PayPalApiError.from("capture order", response);

    return (await response.json()) as CaptureOrderResponse;
  }

  /**
   * create a product
   */
  async create_product(
    product_data: CreateProductRequest
  ): Promise<CreateProductResponse> {
    const token = await this.get_access_token();

    const response = await this.fetch(
      `${this.config.api_url}${create_product_path}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(product_data),
      }
    );

    if (!response.ok)
      throw await PayPalApiError.from("create product", response);

    return (await response.json()) as CreateProductResponse;
  }

  /**
   * create a billing plan
   *
   * pass request_id to make creation idempotent: on a retry after a timeout,
   * paypal returns the original plan instead of creating a duplicate.
   */
  async create_plan(
    plan_data: CreatePlanRequest,
    request_id?: string
  ): Promise<CreatePlanResponse> {
    const token = await this.get_access_token();

    const response = await this.fetch(
      `${this.config.api_url}${create_plan_path}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          ...(request_id && { "PayPal-Request-Id": request_id }),
        },
        body: JSON.stringify(plan_data),
      }
    );

    if (!response.ok) throw await PayPalApiError.from("create plan", response);

    return (await response.json()) as CreatePlanResponse;
  }

  /**
   * list billing plans
   */
  async get_plans(params?: GetPlansParams): Promise<GetPlansResponse> {
    const token = await this.get_access_token();

    const url = new URL(`${this.config.api_url}${get_plans_path}`);
    if (params) {
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined) {
          url.searchParams.append(key, String(value));
        }
      }
    }

    const response = await this.fetch(url.toString(), {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
    });

    if (!response.ok) throw await PayPalApiError.from("get plans", response);

    return (await response.json()) as GetPlansResponse;
  }

  /**
   * get a single billing plan by ID
   */
  async get_plan(plan_id: string): Promise<GetPlanResponse> {
    const token = await this.get_access_token();

    const path = get_plan_path.replace("{id}", plan_id);
    const response = await this.fetch(`${this.config.api_url}${path}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
    });

    if (!response.ok) throw await PayPalApiError.from("get plan", response);

    return (await response.json()) as GetPlanResponse;
  }

  /**
   * deactivate a billing plan
   */
  async deactivate_plan(plan_id: string): Promise<void> {
    const token = await this.get_access_token();

    const path = deactivate_plan_path.replace("{id}", plan_id);
    const response = await this.fetch(`${this.config.api_url}${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
    });

    if (!response.ok)
      throw await PayPalApiError.from("deactivate plan", response);

    // 204 no content - no response body
  }

  /**
   * create a subscription
   *
   * pass request_id to make creation idempotent: on a retry after a timeout,
   * paypal returns the original subscription instead of creating a duplicate.
   */
  async create_subscription(
    subscription_data: CreateSubscriptionRequest,
    request_id?: string
  ): Promise<CreateSubscriptionResponse> {
    const token = await this.get_access_token();

    const response = await this.fetch(
      `${this.config.api_url}${create_subscription_path}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          ...(request_id && { "PayPal-Request-Id": request_id }),
        },
        body: JSON.stringify(subscription_data),
      }
    );

    if (!response.ok)
      throw await PayPalApiError.from("create subscription", response);

    return (await response.json()) as CreateSubscriptionResponse;
  }

  /**
   * get a subscription by ID
   * @param opts.fields opt-in fields paypal leaves out of the response unless asked
   */
  async get_subscription(
    subscription_id: string,
    opts: { fields?: ("last_failed_payment" | "plan")[] } = {}
  ): Promise<GetSubscriptionResponse> {
    const token = await this.get_access_token();

    const path = get_subscription_path.replace("{id}", subscription_id);
    const query = opts.fields?.length
      ? `?${new URLSearchParams({ fields: opts.fields.join(",") })}`
      : "";
    const response = await this.fetch(`${this.config.api_url}${path}${query}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
    });

    if (!response.ok)
      throw await PayPalApiError.from("get subscription", response);

    return (await response.json()) as GetSubscriptionResponse;
  }

  /**
   * get a payments v2 capture by ID
   */
  async get_capture(capture_id: string): Promise<Capture> {
    return this.get(
      "get capture",
      get_capture_path.replace("{capture_id}", capture_id)
    );
  }

  /**
   * get a payments v1 sale by ID — a subscription's charge
   */
  async get_sale(sale_id: string): Promise<Sale> {
    return this.get("get sale", get_sale_path.replace("{sale_id}", sale_id));
  }

  private async get<T>(op: string, path: string): Promise<T> {
    const token = await this.get_access_token();
    const response = await this.fetch(`${this.config.api_url}${path}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
    });
    if (!response.ok) throw await PayPalApiError.from(op, response);
    return (await response.json()) as T;
  }

  /**
   * cancel a subscription
   */
  async cancel_subscription(
    subscription_id: string,
    cancel_data: CancelSubscriptionRequest
  ): Promise<void> {
    const token = await this.get_access_token();

    const path = cancel_subscription_path.replace("{id}", subscription_id);
    const response = await this.fetch(`${this.config.api_url}${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(cancel_data),
    });

    if (!response.ok)
      throw await PayPalApiError.from("cancel subscription", response);

    // 204 no content - no response body
  }
}
