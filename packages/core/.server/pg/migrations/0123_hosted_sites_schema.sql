ALTER TABLE "partner_payments" DROP CONSTRAINT "partner_payments_method_check";--> statement-breakpoint
ALTER TABLE "connector_codes" ADD COLUMN "app" text;--> statement-breakpoint
ALTER TABLE "connector_keys" ADD COLUMN "app" text;--> statement-breakpoint
ALTER TABLE "donations" ADD COLUMN "stock_name" text;--> statement-breakpoint
ALTER TABLE "donations" ADD COLUMN "stock_ticker" text;--> statement-breakpoint
ALTER TABLE "donations" ADD COLUMN "stock_shares" numeric(14, 6);--> statement-breakpoint
ALTER TABLE "forms" ADD COLUMN "site_form_id" text;--> statement-breakpoint
ALTER TABLE "hosted_sites" ADD COLUMN "forms_moved_at" timestamptz;--> statement-breakpoint
ALTER TABLE "partner_payments" ADD COLUMN "told_at" timestamptz;--> statement-breakpoint
ALTER TABLE "partner_payments" ADD COLUMN "gift_url" text;--> statement-breakpoint
-- not valid: every existing row has null stock columns, so a full scan of donations proves nothing
ALTER TABLE "donations" ADD CONSTRAINT "donations_stock_check" CHECK (num_nonnulls("donations"."stock_name", "donations"."stock_ticker", "donations"."stock_shares") IN (0, 3)) NOT VALID;--> statement-breakpoint
ALTER TABLE "partner_payments" ADD CONSTRAINT "partner_payments_method_check" CHECK ("partner_payments"."method" in ('card','ach','apple_pay','google_pay','paypal','venmo','daf','crypto','stock','ira_qcd','check'));