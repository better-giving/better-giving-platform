import crypto from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const capture_exception_mock = vi.hoisted(() => vi.fn());
const donation_get_mock = vi.hoisted(() => vi.fn());
const write_on_mock = vi.hoisted(() => vi.fn());
const send_alert_mock = vi.hoisted(() => vi.fn());
const get_payment_mock = vi.hoisted(() => vi.fn());
const enqueue_daily_mock = vi.hoisted(() => vi.fn());
const schedule_mock = vi.hoisted(() => vi.fn());

vi.mock("@sentry/core", () => ({
  captureException: capture_exception_mock,
}));
vi.mock("$/env", () => ({
  nowpayments: { ipn_secret: "ipn-secret" },
  stage: "test",
}));
vi.mock("$/kit/slack", () => ({
  aws_monitor: { send_alert: send_alert_mock },
}));
vi.mock("$/kit/queue", () => ({
  enqueue: vi.fn(),
  enqueue_daily: enqueue_daily_mock,
  schedule: schedule_mock,
}));
vi.mock("$/kit/nowpayments", () => ({
  np: { get_payment: get_payment_mock },
}));
vi.mock("$/pg/db", () => ({ db: {} }));
vi.mock("$/pg/queries/donation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("$/pg/queries/donation")>()),
  donation_get: donation_get_mock,
}));
vi.mock("./handlers/write", () => ({ write_on: write_on_mock }));
vi.mock("./handlers/confirming", () => ({ handle_confirming: vi.fn() }));
vi.mock("./handlers/failed", () => ({ handle_failed: vi.fn() }));
vi.mock("./handlers/repeat", () => ({ handle_repeat: vi.fn() }));
vi.mock("./handlers/settled", () => ({ handle_settled: vi.fn() }));

const { action } = await import("./route");
const { handle_confirming } = await import("./handlers/confirming");
const { handle_settled } = await import("./handlers/settled");

const post = (body: string, headers: Record<string, string> = {}): Request =>
  new Request("https://x/api/nowpayments-webhook", {
    method: "POST",
    body,
    headers,
  });

const invoke = async (request: Request): Promise<Response> =>
  (await action({ request } as any)) as Response;

const hmac = (canonical: string, secret = "ipn-secret"): string =>
  crypto.createHmac("sha512", secret).update(canonical).digest("hex");

/** payload keys written in sorted order, so the posted body is its own canonical form */
const deliver = (payload: Record<string, unknown>): Promise<Response> => {
  get_payment_mock.mockResolvedValue(payload);
  const body = JSON.stringify(payload);
  return invoke(post(body, { "x-nowpayments-sig": hmac(body) }));
};

beforeEach(() => {
  vi.clearAllMocks();
  get_payment_mock.mockReset();
  get_payment_mock.mockResolvedValue({
    order_id: "don-1",
    payment_id: 42,
    payment_status: "waiting",
  });
});

describe("api.nowpayments-webhook action", () => {
  // the signature header here is arbitrary and never checked: the parse runs
  // first, so this branch is the one an anonymous caller reaches. both halves
  // of the assertion are the point — the status, so nowpayments stops retrying
  // a payload no retry can fix, and the silence, so a stranger cannot page us.
  it("returns 400 unreported when the body isn't json", async () => {
    const res = await invoke(
      post("not-json", { "x-nowpayments-sig": "deadbeef" })
    );

    expect(res.status).toBe(400);
    expect(capture_exception_mock).not.toHaveBeenCalled();
  });

  it("returns 400 when the signature header is absent", async () => {
    const res = await invoke(post('{"payment_status":"finished"}'));

    expect(res.status).toBe(400);
    expect(capture_exception_mock).not.toHaveBeenCalled();
  });

  it("returns 400 unreported when the signature doesn't match the payload", async () => {
    const res = await invoke(
      post('{"payment_status":"waiting","order_id":"don-1","payment_id":42}', {
        "x-nowpayments-sig": "deadbeef",
      })
    );

    expect(res.status).toBe(400);
    expect(write_on_mock).not.toHaveBeenCalled();
    expect(capture_exception_mock).not.toHaveBeenCalled();
  });

  it("dispatches a payload whose signature verifies", async () => {
    donation_get_mock.mockResolvedValue({ id: "don-1", status: "intent" });
    write_on_mock.mockResolvedValue({ op: "record" });
    const body =
      '{"payment_status":"waiting","order_id":"don-1","payment_id":42}';
    const sig = hmac(
      '{"order_id":"don-1","payment_id":42,"payment_status":"waiting"}'
    );

    const res = await invoke(post(body, { "x-nowpayments-sig": sig }));

    expect(res.status).toBe(200);
    await expect(res.text()).resolves.toBe("ok");
    expect(get_payment_mock).toHaveBeenCalledExactlyOnceWith(
      42,
      expect.any(Number)
    );
    // nowpayments waits 3s for the answer
    expect(get_payment_mock.mock.calls[0][1]).toBeLessThan(3000);
    expect(write_on_mock).toHaveBeenCalledWith(
      "don-1",
      expect.objectContaining(JSON.parse(body)),
      { repeat: false },
      "record",
      { via_extra: "42" }
    );
    expect(capture_exception_mock).not.toHaveBeenCalled();
  });

  // `fee` in the key order of the published IPN example
  // (https://documenter.getpostman.com/view/7907941/2s93JusNJt, Webhooks
  // Examples → Payments); they sign the payload sorted at every depth
  const fee_body =
    '{"payment_status":"waiting","order_id":"don-1","payment_id":42,"fee":{"currency":"btc","depositFee":0.09853637216235617,"withdrawalFee":0,"serviceFee":0}}';
  const fee_deep_sorted =
    '{"fee":{"currency":"btc","depositFee":0.09853637216235617,"serviceFee":0,"withdrawalFee":0},"order_id":"don-1","payment_id":42,"payment_status":"waiting"}';

  it("verifies a nested fee posted unsorted and signed deep-sorted", async () => {
    donation_get_mock.mockResolvedValue({ id: "don-1", status: "intent" });
    write_on_mock.mockResolvedValue({ op: "record" });

    const res = await invoke(
      post(fee_body, { "x-nowpayments-sig": hmac(fee_deep_sorted) })
    );

    expect(res.status).toBe(200);
    expect(write_on_mock).toHaveBeenCalledOnce();
  });

  it("rejects a signature over a top-level-only sort", async () => {
    const sig = hmac(
      '{"fee":{"currency":"btc","depositFee":0.09853637216235617,"withdrawalFee":0,"serviceFee":0},"order_id":"don-1","payment_id":42,"payment_status":"waiting"}'
    );

    const res = await invoke(post(fee_body, { "x-nowpayments-sig": sig }));

    expect(res.status).toBe(400);
    expect(write_on_mock).not.toHaveBeenCalled();
    expect(capture_exception_mock).not.toHaveBeenCalled();
  });

  it("rejects a truncated signature with 400, not a compare throw", async () => {
    const sig = hmac(fee_deep_sorted).slice(0, 64);

    const res = await invoke(post(fee_body, { "x-nowpayments-sig": sig }));

    expect(res.status).toBe(400);
    expect(write_on_mock).not.toHaveBeenCalled();
    expect(capture_exception_mock).not.toHaveBeenCalled();
  });

  it("acknowledges a payment with no order_id without touching a donation", async () => {
    const res = await deliver({
      order_id: null,
      payment_id: 42,
      payment_status: "finished",
    });

    expect(res.status).toBe(200);
    expect(get_payment_mock).not.toHaveBeenCalled();
    expect(write_on_mock).not.toHaveBeenCalled();
    expect(handle_settled).not.toHaveBeenCalled();
    expect(capture_exception_mock).not.toHaveBeenCalled();
  });

  it("logs the payment's ids as top-level fields", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    donation_get_mock.mockResolvedValue(undefined);
    await deliver({
      order_id: "don-404",
      parent_payment_id: 7,
      payment_id: 42,
      payment_status: "finished",
    });

    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "nowpayments_webhook",
        order_id: "don-404",
        payment_id: 42,
        status: "finished",
        parent_payment_id: 7,
      })
    );
    info.mockRestore();
  });

  it("acknowledges an unrecognized status without settling or writing", async () => {
    donation_get_mock.mockResolvedValue({ id: "don-1", status: "intent" });
    const res = await deliver({
      order_id: "don-1",
      payment_id: 42,
      payment_status: "on_hold",
    });

    expect(res.status).toBe(200);
    expect(handle_settled).not.toHaveBeenCalled();
    expect(handle_confirming).not.toHaveBeenCalled();
    expect(write_on_mock).not.toHaveBeenCalled();
    expect(send_alert_mock).not.toHaveBeenCalled();
  });

  it("settles an underpayment in one step, flagged partial", async () => {
    const prior = { id: "don-1", status: "confirmed", currency: "ETH" };
    donation_get_mock.mockResolvedValue(prior);
    vi.mocked(handle_settled).mockResolvedValue({
      op: "settled",
      id: "don-1",
      late: false,
    });
    const payload = {
      actually_paid: 0.4,
      order_id: "don-1",
      outcome_amount: 790,
      outcome_currency: "usdc",
      pay_amount: 0.5,
      pay_currency: "eth",
      payment_id: 42,
      payment_status: "partially_paid",
    };

    const res = await deliver(payload);

    expect(res.status).toBe(200);
    expect(handle_confirming).not.toHaveBeenCalled();
    expect(handle_settled).toHaveBeenCalledWith(
      expect.objectContaining(payload),
      prior
    );
    const [alert] = send_alert_mock.mock.calls[0];
    expect(alert.title).toMatch(/partial/i);
    expect(alert.title).not.toMatch(/late/i);
    expect(alert.body).toContain("0.4 of 0.5 ETH");
  });

  it("acts on the looked-up payment, and logs it, without the donor's wallet or email", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    donation_get_mock.mockResolvedValue({ id: "don-1", status: "intent" });
    write_on_mock.mockResolvedValue({ op: "record" });
    await deliver({
      customer_email: "donor@test.com",
      order_id: "don-1",
      pay_address: "0xdonor",
      payment_id: 42,
      payment_status: "waiting",
    });

    const acted_on = JSON.stringify(write_on_mock.mock.calls[0]);
    const logged = JSON.stringify(info.mock.calls);
    info.mockRestore();
    expect(acted_on).toContain("don-1");
    expect(logged).toContain("don-1");
    expect(acted_on + logged).not.toMatch(/donor@test.com|0xdonor/);
  });

  it.each(["../v1/payment/42", "1e3", "9007199254740993", -42, null])(
    "looks nothing up for a notice whose payment id is %s, and tells staff at once",
    async (payment_id) => {
      const res = await deliver({
        order_id: "don-1",
        payment_id,
        payment_status: "finished",
      });

      expect(res.status).toBe(200);
      expect(get_payment_mock).not.toHaveBeenCalled();
      expect(handle_settled).not.toHaveBeenCalled();
      expect(schedule_mock).not.toHaveBeenCalled();
      expect(enqueue_daily_mock).toHaveBeenCalledOnce();
    }
  );

  // the queue refuses a dedupe key with a colon in it, and slack renders markup
  it("strips a forged notice's own values before they reach the queue key or the staff message", async () => {
    const res = await deliver({
      order_id: "<!channel>:don",
      payment_id: "<https://x.test|7>",
      payment_status: "fin:ished",
    });

    expect(res.status).toBe(200);
    const [notice] = enqueue_daily_mock.mock.calls[0];
    expect(notice.dedupe).toMatch(/^[\w.-]+$/);
    expect(notice.payload.alert.body).not.toMatch(/[<>|]/);
  });
});
