ALTER TABLE "partner_payments" ADD COLUMN "capture_alert_order_id" text;--> statement-breakpoint
ALTER TABLE "partner_recurring" ADD COLUMN "stop_kind" text;--> statement-breakpoint
ALTER TABLE "partner_recurring" ADD COLUMN "stop_id" text;--> statement-breakpoint
ALTER TABLE "partner_recurring" ADD COLUMN "stop_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "partner_recurring" ADD COLUMN "stop_last_error" text;--> statement-breakpoint
ALTER TABLE "partner_recurring" ADD COLUMN "stop_next_at" timestamptz;--> statement-breakpoint
ALTER TABLE "partner_recurring" ADD COLUMN "stop_confirmed_at" timestamptz;--> statement-breakpoint
ALTER TABLE "partner_recurring" ADD COLUMN "stop_alerted_at" timestamptz;--> statement-breakpoint
CREATE INDEX "partner_recurring_stop_due_idx" ON "partner_recurring" USING btree ("stop_next_at") WHERE "partner_recurring"."stop_id" is not null and "partner_recurring"."stop_confirmed_at" is null;--> statement-breakpoint
ALTER TABLE "partner_recurring" ADD CONSTRAINT "partner_recurring_stop_kind" CHECK ("partner_recurring"."stop_kind" in ('stripe_subscription', 'stripe_setup_intent', 'paypal_subscription')) NOT VALID;--> statement-breakpoint
ALTER TABLE "partner_recurring" VALIDATE CONSTRAINT "partner_recurring_stop_kind";