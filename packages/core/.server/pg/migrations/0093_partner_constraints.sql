ALTER TABLE "partner_recurring" ADD CONSTRAINT "partner_recurring_ended" CHECK (("partner_recurring"."state" in ('lapsed', 'ended')) = ("partner_recurring"."ended_at" is not null)) NOT VALID;--> statement-breakpoint
ALTER TABLE "partner_recurring" VALIDATE CONSTRAINT "partner_recurring_ended";--> statement-breakpoint
ALTER TABLE "partner_recurring" ADD CONSTRAINT "partner_recurring_interval" CHECK ("partner_recurring"."interval" in ('weekly', 'monthly', 'yearly')) NOT VALID;--> statement-breakpoint
ALTER TABLE "partner_recurring" VALIDATE CONSTRAINT "partner_recurring_interval";--> statement-breakpoint
ALTER TABLE "partner_wallet_hosts" ADD CONSTRAINT "partner_wallet_hosts_host_lower" CHECK ("partner_wallet_hosts"."host" = lower("partner_wallet_hosts"."host")) NOT VALID;--> statement-breakpoint
ALTER TABLE "partner_wallet_hosts" VALIDATE CONSTRAINT "partner_wallet_hosts_host_lower";
