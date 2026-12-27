ALTER TABLE "partner_payments" DROP CONSTRAINT "partner_payments_method_check";--> statement-breakpoint
ALTER TABLE "forms" ADD COLUMN "site_form_id" text;--> statement-breakpoint
ALTER TABLE "hosted_sites" ADD COLUMN "forms_moved_at" timestamptz;--> statement-breakpoint
ALTER TABLE "partner_payments" ADD COLUMN "told_at" timestamptz;--> statement-breakpoint
ALTER TABLE "partner_payments" ADD CONSTRAINT "partner_payments_method_check" CHECK ("partner_payments"."method" in ('card','ach','apple_pay','google_pay','paypal','venmo','daf','crypto','stock','ira_qcd'));