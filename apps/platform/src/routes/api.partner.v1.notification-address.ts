import * as v from "valibot";
import {
  hosting_client,
  HostingError,
  idempotency_key,
} from "$/hosting/client";
import { get_site } from "$/hosting/registry";
import { open_key, partner_route } from "$/partner/gate";
import { problem, provider_error, rate_limited } from "$/partner/problem";
import { db } from "$/pg/db";
import type { Route } from "./+types/api.partner.v1.notification-address";

// Match Hosting's isMailAddress. Trim whitespace without changing the local part.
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
  async ({ request, context }: Route.ActionArgs) => {
    if (request.method !== "PUT") return problem("not_found");
    const live = await open_key(db, request, "list_write", context);
    if (live instanceof Response) return live;
    const site = await get_site(db, live.npo_id);
    const is_binding = live.id === `binding:${live.npo_id}`;
    if (
      !site ||
      site.state === "failed" ||
      (!is_binding && site.partner_key_id !== live.id)
    ) {
      return problem("key_invalid");
    }

    const body = v.safeParse(address, await request.json().catch(() => null));
    if (!body.success) return problem("unprocessable");
    const key = request.headers.get("idempotency-key");
    if (!key) return problem("invalid_request");
    if (key !== idempotency_key.notification_address(body.output.version))
      return problem("idempotency_conflict");

    const registry = hosting_client();
    if (!registry) return provider_error(503, undefined, 60);
    // Hosting arbitrates versions, even on retries when an acknowledgement was lost.
    try {
      await registry.put_notification_address(site.label, body.output);
    } catch (error) {
      // Never forward or report upstream details. They may contain the address.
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
