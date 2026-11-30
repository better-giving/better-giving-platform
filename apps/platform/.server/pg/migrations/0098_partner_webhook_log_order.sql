-- partner_events_due_idx served the old push, which no longer reads partner_events' delivery columns; dropping it ends a write on every event
DROP INDEX "partner_events_due_idx";--> statement-breakpoint
DROP INDEX "partner_webhook_deliveries_log_idx";--> statement-breakpoint
ALTER TABLE "partner_webhook_deliveries" ADD COLUMN "occurred_at" timestamptz DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "partner_webhook_deliveries" ADD COLUMN "claimed_until" timestamptz;--> statement-breakpoint
-- rows from before this migration take their created_at: the event's own time, except where a resend or resume has since moved it to when it was queued again
UPDATE "partner_webhook_deliveries" SET "occurred_at" = "created_at";--> statement-breakpoint
CREATE INDEX "partner_webhook_deliveries_log_idx" ON "partner_webhook_deliveries" USING btree ("endpoint_id","occurred_at" DESC NULLS LAST,"id" DESC NULLS LAST);