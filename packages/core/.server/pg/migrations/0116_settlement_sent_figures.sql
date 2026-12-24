ALTER TABLE "settlements" ADD COLUMN "arrived_minor" bigint;--> statement-breakpoint
ALTER TABLE "settlements" ADD COLUMN "arrived_currency" text;--> statement-breakpoint
ALTER TABLE "settlements" ADD COLUMN "fee_minor" bigint;