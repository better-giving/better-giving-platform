import crypto from "node:crypto";
import { report_resp } from "#/errors/report";
import type { NP } from "@/nowpayments/types";
import { msg } from "@/queue";
import { nowpayments } from "$/env";
import { schedule } from "$/kit/queue";
import type { Route } from "./+types/route";
import { dispatch } from "./handlers/dispatch";
import { UnconfirmedError } from "./handlers/lookup";
import { log_ipn } from "./handlers/payment";

/** nowpayments waits 3s for the answer to a notice, the re-check's send included */
const LOOKUP_TIMEOUT_MS = 2_000;

// mirrors the official sdk's `sortObjectDeep`: default code-unit `.sort()`, into
// objects and arrays. the docs' prose `JSON.stringify(p, Object.keys(p).sort())`
// is wrong — a replacer array drops every nested key not also top-level.
const sort_deep = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sort_deep);
  if (value && typeof value === "object" && value.constructor === Object) {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      sorted[key] = sort_deep((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
};

const is_signed = (payload: unknown, sig: string, secret: string): boolean => {
  const expected = Buffer.from(
    crypto
      .createHmac("sha512", secret)
      .update(JSON.stringify(sort_deep(payload)))
      .digest("hex"),
    "hex"
  );
  const actual = Buffer.from(sig.trim(), "hex");
  return (
    expected.length === actual.length &&
    crypto.timingSafeEqual(expected, actual)
  );
};

const recheck_later = (n: NP.PaymentPayload): Promise<void> =>
  schedule(
    msg("nowpayments-recheck", {
      payment_id: n.payment_id,
      order_id: n.order_id,
      parent_payment_id: n.parent_payment_id ?? null,
      payment_status: n.payment_status,
      fee: n.fee,
    })
  );

export async function action({ request }: Route.ActionArgs) {
  const sig = request.headers.get("x-nowpayments-sig");
  if (!sig) return new Response("invalid request", { status: 400 });

  const body = await request.text();

  // a body that isn't json is permanent — redelivery cannot make it parse — so
  // it answers 400 like the two branches around it rather than a 5xx.
  // nowpayments documents only that the callback "must return a 200 OK"; a 500
  // is assumed failed and redelivered, and nothing in their docs deactivates an
  // ipn over repeated 4xx — which is the one way answering 400 here would cost
  // us the webhook.
  //
  // unreported for the same reason the signature mismatch below is: the
  // signature is computed over the *parsed* payload, so this runs before
  // anything has proved the caller holds the ipn secret, and an anonymous
  // request must not be able to page the team. logged, so a genuine change in
  // what nowpayments sends is still visible as a rate.
  let notice: NP.PaymentPayload;
  try {
    notice = JSON.parse(body || "{}");
  } catch {
    console.warn({
      event: "nowpayments_webhook_unparseable",
      provider: "nowpayments",
    });
    return new Response("invalid request", { status: 400 });
  }

  try {
    if (!is_signed(notice, sig, nowpayments.ipn_secret)) {
      return new Response("invalid request", { status: 400 });
    }
    await dispatch(notice, LOOKUP_TIMEOUT_MS).catch(async (err) => {
      if (!(err instanceof UnconfirmedError)) throw err;
      await recheck_later(notice);
      log_ipn(notice, `${err.why}, re-check queued`);
    });
    // the body never echoes a donation — the record carries donor details
    return new Response("ok");
  } catch (err) {
    return report_resp(err, "Unknown error occurred");
  }
}
