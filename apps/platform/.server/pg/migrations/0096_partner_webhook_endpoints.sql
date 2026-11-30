CREATE TABLE "partner_webhook_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"endpoint_id" uuid NOT NULL,
	"event_id" text NOT NULL,
	"event_type" text NOT NULL,
	"result" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_attempt_at" timestamptz DEFAULT now() NOT NULL,
	"last_status" integer,
	"next_attempt_at" timestamptz,
	"created_at" timestamptz DEFAULT now() NOT NULL,
	CONSTRAINT "partner_webhook_deliveries_result" CHECK ("partner_webhook_deliveries"."result" in ('delivered', 'failed', 'retrying', 'abandoned'))
);
--> statement-breakpoint
CREATE TABLE "partner_webhook_endpoints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"npo_id" integer NOT NULL,
	"url" text NOT NULL,
	"event_types" text[] NOT NULL,
	"state" text NOT NULL,
	"secret_sealed" text NOT NULL,
	"previous_secret_sealed" text,
	"previous_secret_until" timestamptz,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"last_success_at" timestamptz,
	"last_failure_at" timestamptz,
	"last_failure_status" integer,
	"created_at" timestamptz DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_at" timestamptz DEFAULT now() NOT NULL,
	CONSTRAINT "partner_webhook_endpoints_state" CHECK ("partner_webhook_endpoints"."state" in ('enabled', 'awaiting_test', 'paused', 'disabled'))
);
--> statement-breakpoint
ALTER TABLE "partner_webhook_deliveries" ADD CONSTRAINT "partner_webhook_deliveries_endpoint_id_partner_webhook_endpoints_id_fk" FOREIGN KEY ("endpoint_id") REFERENCES "public"."partner_webhook_endpoints"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_webhook_endpoints" ADD CONSTRAINT "partner_webhook_endpoints_npo_id_npos_id_fk" FOREIGN KEY ("npo_id") REFERENCES "public"."npos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_webhook_endpoints" ADD CONSTRAINT "partner_webhook_endpoints_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "partner_webhook_deliveries_endpoint_event_idx" ON "partner_webhook_deliveries" USING btree ("endpoint_id","event_id");--> statement-breakpoint
CREATE INDEX "partner_webhook_deliveries_log_idx" ON "partner_webhook_deliveries" USING btree ("endpoint_id","last_attempt_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "partner_webhook_deliveries_due_idx" ON "partner_webhook_deliveries" USING btree ("next_attempt_at") WHERE "partner_webhook_deliveries"."result" = 'retrying' and "partner_webhook_deliveries"."next_attempt_at" is not null;--> statement-breakpoint
CREATE INDEX "partner_webhook_endpoints_npo_idx" ON "partner_webhook_endpoints" USING btree ("npo_id","created_at");--> statement-breakpoint
-- carry-over: a tenant with a host keeps pushing, to the same url, under the same secret, as one endpoint. a tenant without a host gets none. `partner_tenants.event_host` (still read by wallet-hosts.ts as the site host) and `.event_secret` (still written by the first key mint) stay; no delivery reads either.
-- `event_host_set` never validated the host, and every send to one that fails `valid_host` (.server/partner/webhook-send.ts) is refused. so the state is `enabled` only when the host passes the SQL mirror of `valid_host` below (keep the two in step: lowercase, has a dot, not an IP, no colon, not a local name, at most 253 characters). any other host is carried `disabled`, with the same url, types and secret, until the partner registers a url again (a `PATCH` returns it to `awaiting_test`)
-- the endpoint dates from its tenant, so a later resume or passing test queues what was missed since then, not only what arrives after this migration
INSERT INTO "partner_webhook_endpoints" ("npo_id", "url", "event_types", "state", "secret_sealed", "created_by", "created_at")
SELECT "npo_id", 'https://' || "event_host" || '/api/sponsor/events',
  ARRAY['payment.settled', 'payment.failed', 'payment.expired', 'payment.refunded', 'payment.refund_failed', 'payment.disputed', 'payment.dispute_closed', 'recurring.charged', 'recurring.failed', 'recurring.ended', 'payout.settled', 'payout.returned', 'availability.changed'],
  CASE WHEN length("event_host") <= 253
    AND "event_host" ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$'
    AND "event_host" !~ '(^|\.)(localhost|local|internal|localdomain|lan|home|corp)$'
  THEN 'enabled' ELSE 'disabled' END, "event_secret", NULL, "created_at"
FROM "partner_tenants"
WHERE "event_host" IS NOT NULL;--> statement-breakpoint
-- the events still kept keep their push state, one delivery each, so a retry in flight carries on and a delivered event is never sent again
INSERT INTO "partner_webhook_deliveries" ("endpoint_id", "event_id", "event_type", "result", "attempts", "last_attempt_at", "last_status", "next_attempt_at", "created_at")
SELECT w."id", e."id", e."type",
  CASE WHEN e."delivered_at" IS NOT NULL THEN 'delivered' WHEN e."abandoned_at" IS NOT NULL THEN 'abandoned' ELSE 'retrying' END,
  e."attempts", COALESCE(e."delivered_at", e."abandoned_at", e."created_at"), e."last_status",
  CASE WHEN e."delivered_at" IS NULL AND e."abandoned_at" IS NULL THEN COALESCE(e."next_attempt_at", now()) END,
  e."created_at"
FROM "partner_events" e
JOIN "partner_webhook_endpoints" w ON w."npo_id" = e."npo_id"
WHERE e."created_at" > now() - interval '90 days';
