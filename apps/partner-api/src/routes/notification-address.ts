import * as v from "valibot";
import {
  hosting_client,
  HostingError,
  idempotency_key,
} from "$/hosting/client";
import { problem, provider_error, rate_limited } from "$/partner/problem";
import { db } from "$/pg/db";
import { type IPartnerArgs, partner_route } from "../partner/gate";
import { open_site } from "../partner/site-gate";

// match hosting's isMailAddress; trim whitespace without changing the local part
const address = v.strictObject({
  version: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
  email: v.nullable(
    v.pipe(
      v.string(),
      v.trim(),
      v.maxLength(254),
      v.regex(/^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/)
    )
  ),
});

export const loader = partner_route(async () => problem("not_found"));

export const action = partner_route(
  async ({ request, context }: IPartnerArgs) => {
    if (request.method !== "PUT") return problem("not_found");
    const open = await open_site(db, request, "list_write", context);
    if (open instanceof Response) return open;

    const body = v.safeParse(address, await request.json().catch(() => null));
    if (!body.success) return problem("unprocessable");
    const key = request.headers.get("idempotency-key");
    if (!key) return problem("invalid_request");
    if (key !== idempotency_key.notification_address(body.output.version))
      return problem("idempotency_conflict");

    const registry = hosting_client();
    if (!registry) return provider_error(503, undefined, 60);
    // hosting arbitrates versions, even on retries when an acknowledgement was lost
    try {
      await registry.put_notification_address(open.site.label, body.output);
    } catch (error) {
      // never forward or report upstream details: they may contain the address
      if (error instanceof HostingError) {
        if (error.status === 409) return problem("idempotency_conflict");
        if (error.status === 422) return problem("unprocessable");
        if (error.status === 429) return rate_limited(60);
        if (error.code === "timeout") return provider_error(504);
        if (error.retryable) return provider_error(503, undefined, 60);
      }
      return provider_error(502);
    }
    return new Response(null, {
      status: 200,
      headers: { "cache-control": "no-store" },
    });
  }
);
