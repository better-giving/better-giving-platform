ALTER TABLE "partner_payments" ADD COLUMN "recorded_donation_id" text GENERATED ALWAYS AS (case when response is not null then donation_id end) STORED;--> statement-breakpoint
ALTER TABLE "partner_payments" ADD CONSTRAINT "partner_payments_recorded_donation_id_donations_id_fk" FOREIGN KEY ("recorded_donation_id") REFERENCES "public"."donations"("id") ON DELETE no action ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "partner_payments" ADD CONSTRAINT "partner_payments_method_check" CHECK ("partner_payments"."method" in ('card','ach','apple_pay','google_pay','paypal','venmo','daf','crypto')) NOT VALID;--> statement-breakpoint
ALTER TABLE "partner_payments" ADD CONSTRAINT "partner_payments_currency_upper_check" CHECK ("partner_payments"."currency" = upper("partner_payments"."currency")) NOT VALID;--> statement-breakpoint
ALTER TABLE "partner_payments" ADD CONSTRAINT "partner_payments_recorded_donation_check" CHECK ("partner_payments"."response" is null or "partner_payments"."donation_id" is not null) NOT VALID;--> statement-breakpoint
ALTER TABLE "partner_payments" VALIDATE CONSTRAINT "partner_payments_recorded_donation_id_donations_id_fk";--> statement-breakpoint
ALTER TABLE "partner_payments" VALIDATE CONSTRAINT "partner_payments_method_check";--> statement-breakpoint
ALTER TABLE "partner_payments" VALIDATE CONSTRAINT "partner_payments_currency_upper_check";--> statement-breakpoint
ALTER TABLE "partner_payments" VALIDATE CONSTRAINT "partner_payments_recorded_donation_check";
